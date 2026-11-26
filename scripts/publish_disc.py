"""Attach the crash-disc release to the static Pages artifact."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.error import HTTPError
from urllib.request import Request, urlopen

SITE = Path("site")
IMAGES = {".chd", ".iso", ".pbp"}
ARCHIVES = {".zip", ".7z"}


def fingerprint(path):
    tree = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(4 * 1024 * 1024):
            tree.update(hashlib.sha256(chunk).digest())
    return tree.hexdigest()


def normalize(path, work):
    if path.suffix.lower() in IMAGES:
        return path
    target = work / "disc"
    subprocess.run(["7z", "x", "-y", f"-o{target}", str(path)], check=True)
    files = [f for f in target.rglob("*") if f.is_file() and "__MACOSX" not in f.parts]
    if any(f.is_symlink() or target.resolve() not in f.resolve().parents for f in files):
        raise ValueError("Invalid archive path")
    images = [f for f in files if f.suffix.lower() in IMAGES | {".cue"}]
    if len(images) != 1:
        raise ValueError("Attach one CHD, ISO, PBP, or an archive with exactly one disc and all its tracks.")
    image = images[0]
    if image.suffix.lower() == ".cue":
        output = work / "crash.chd"
        subprocess.run(["chdman", "createcd", "-i", str(image), "-o", str(output)], check=True)
        return output
    return image


def publish():
    repo = os.environ["GITHUB_REPOSITORY"]
    api = f"https://api.github.com/repos/{repo}/releases/tags/crash-disc"
    req = Request(api, headers={"Authorization": "Bearer " + os.environ["GITHUB_TOKEN"],
                                "Accept": "application/vnd.github+json", "User-Agent": "violet-pocket-ps1"})
    try:
        with urlopen(req, timeout=30) as response:
            release = json.load(response)
    except HTTPError as error:
        if error.code != 404:
            raise
        print("Crash disc release is pending. Local import is available.")
        return
    assets = [a for a in release["assets"] if Path(a["name"]).suffix.lower() in IMAGES | ARCHIVES]
    if len(assets) != 1:
        raise ValueError("The crash-disc release must have exactly one supported game attachment.")
    asset = assets[0]
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        extension = Path(asset["name"]).suffix.lower()
        raw = work / ("upload" + extension)
        subprocess.run(["curl", "--fail", "--location", "--retry", "3", "--output", str(raw),
                        asset["browser_download_url"]], check=True)
        if raw.stat().st_size != asset["size"] or not raw.stat().st_size:
            raise ValueError("Incomplete game download")
        path = normalize(raw, work)
        game_id = fingerprint(path)
        ext = path.suffix.lower()
        media = SITE / "media" / (game_id + ext)
        media.parent.mkdir(exist_ok=True)
        shutil.copyfile(path, media)
        (SITE / "disc.json").write_text(json.dumps({"id": game_id, "ext": ext[1:],
                                                    "url": "media/" + media.name}), encoding="utf-8")
        print("Bundled Crash Bandicoot:", media.stat().st_size, "bytes")


if __name__ == "__main__":
    publish()
