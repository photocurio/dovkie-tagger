"""Reads and writes genre tags for Dovkie Tagger. Needs mutagen (pip3 install --user mutagen).

    python3 tags.py scan ROOT              JSON list of albums (folders with audio) under ROOT
    python3 tags.py album ROOT DIR...      the same, for just these album folders
    python3 tags.py set ROOT GENRE DIR...  sets GENRE on every track in these album folders
    python3 tags.py change ROOT LOG GENRE DIR...
                                           the same, after saving their old genres to the file LOG
    python3 tags.py undo ROOT LOG          puts back the genres saved in LOG
    python3 tags.py cover ROOT DIR         the album's cover image, as raw bytes

DIR is relative to ROOT. Only the genre tag is ever written.
"""
import json, os, re, sys
import mutagen
from mutagen.id3 import ID3, TCON
from mutagen.mp4 import MP4

AUDIO = (".flac", ".m4a", ".mp3", ".aif", ".aiff", ".ogg")
SKIP = {"Radio"}  # top-level folders the tagger leaves alone
COVER_NAMES = ("cover", "folder", "front", "album")


def tracks(path):
    return sorted(
        os.path.join(path, f) for f in os.listdir(path)
        if f.lower().endswith(AUDIO) and not f.startswith(".")
    )


def get_genres(path):
    f = mutagen.File(path)
    if f is None or f.tags is None:
        return []
    if isinstance(f.tags, ID3):
        return [g for frame in f.tags.getall("TCON") for g in frame.genres]
    if isinstance(f, MP4):
        names = list(f.tags.get("\xa9gen", []))
        if not names and "gnre" in f.tags:  # old numeric genre
            from mutagen._constants import GENRES
            names = [GENRES[n - 1] for n in f.tags["gnre"] if 0 < n <= len(GENRES)]
        return names
    return list(f.tags.get("genre", []))


def open_audio(path):
    f = mutagen.File(path)
    if f is None:
        raise ValueError("not an audio file: " + path)
    return f


def save(f):
    if isinstance(f.tags, ID3):
        # Keep the file's ID3 version (mutagen would otherwise upgrade 2.3 to 2.4),
        # and keep tags with several values as they are.
        f.save(v2_version=3 if f.tags.version[1] == 3 else 4, v23_sep=None)
    else:
        f.save()


def read_raw(path):
    """The genre tag exactly as stored, in a form restore_raw can put back."""
    f = open_audio(path)
    if f.tags is None:
        return {}
    if isinstance(f.tags, ID3):
        return {"id3": [[int(fr.encoding), list(fr.text)] for fr in f.tags.getall("TCON")]}
    if isinstance(f, MP4):
        return {"mp4": list(f.tags.get("\xa9gen", []))}
    return {"vorbis": [[k, v] for k, v in list.__iter__(f.tags) if k.lower() == "genre"]}


def restore_raw(path, raw):
    f = open_audio(path)
    if f.tags is None:
        return
    if isinstance(f.tags, ID3):
        f.tags.delall("TCON")
        for encoding, text in raw.get("id3", []):
            f.tags.add(TCON(encoding=encoding, text=text))
    elif isinstance(f, MP4):
        f.tags.pop("\xa9gen", None)
        if raw.get("mp4"):
            f.tags["\xa9gen"] = raw["mp4"]
    else:
        if "genre" in f.tags:
            del f.tags["genre"]
        for k, v in raw.get("vorbis", []):
            f.tags.append((k, v))
    save(f)


def set_genre(path, genre):
    f = open_audio(path)
    if f.tags is None:
        f.add_tags()
    if isinstance(f.tags, ID3):
        f.tags.delall("TCON")
        f.tags.add(TCON(encoding=3, text=[genre]))
    elif isinstance(f, MP4):
        f.tags["\xa9gen"] = [genre]
        f.tags.pop("gnre", None)
    else:
        f.tags["genre"] = [genre]
    save(f)


def write_log(path, log):
    # Written whole or not at all, so a crash can't leave half a file.
    with open(path + ".part", "w", encoding="utf-8") as fh:
        json.dump(log, fh)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(path + ".part", path)


def set_all(root, log_path, genre, dirs):
    # The old genres are on disk before the first file changes, so even a
    # change that stops halfway can be undone.
    files = [os.path.join(d, os.path.basename(t)) for d in dirs for t in tracks(os.path.join(root, d))]
    old = [{"file": rel, "old": read_raw(os.path.join(root, rel))} for rel in files]
    write_log(log_path, {"root": os.path.realpath(root), "genre": genre, "dirs": dirs, "tracks": old})
    for rel in files:
        set_genre(os.path.join(root, rel), genre)
    return {"tracks": len(files)}


def undo(root, log_path):
    with open(log_path, encoding="utf-8") as fh:
        log = json.load(fh)
    if log["root"] != os.path.realpath(root):
        raise ValueError("that change was made in another music folder")
    restored, skipped, failed = 0, 0, []
    for t in log["tracks"]:
        path = os.path.join(root, t["file"])
        try:
            inside(root, os.path.dirname(t["file"]))
            # Leave tracks alone if they're gone, or were retagged elsewhere since.
            if not os.path.isfile(path) or get_genres(path) != [log["genre"]]:
                skipped += 1
                continue
            restore_raw(path, t["old"])
            restored += 1
        except Exception as e:
            if os.path.isdir(os.path.dirname(path)):
                failed.append((t, str(e)))
            else:
                skipped += 1
    if failed:
        # Keep just these, so Undo can be tried again.
        write_log(log_path, dict(log, tracks=[t for t, _ in failed]))
    else:
        os.remove(log_path)
    return {"restored": restored, "skipped": skipped, "failed": len(failed), "error": failed[0][1] if failed else ""}


def album(root, rel):
    path = os.path.join(root, rel)
    files = tracks(path)
    genres = set()
    for t in files:
        try:
            names = [g.strip() for g in get_genres(t)]
        except Exception as e:
            raise ValueError("can't read %s (%s)" % (os.path.relpath(t, root), e))
        names = [g for g in names if g and g.lower() != "no genre"]
        genres.add(names[0] if names else "")
    folder = os.path.basename(rel)
    m = re.match(r"^(\d{4}) - (.+)$", folder)
    return {
        "dir": rel,
        "artist": rel.split(os.sep)[0],
        "album": (m.group(2) if m else folder).replace("：", ":"),
        "year": m.group(1) if m else "",
        "tracks": len(files),
        "genres": sorted(genres),  # "" means a track with no genre
    }


def scan(root):
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel = os.path.relpath(dirpath, root)
        if rel == ".":
            dirnames[:] = [d for d in dirnames if d not in SKIP and not d.startswith(".")]
            continue
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        if any(f.lower().endswith(AUDIO) and not f.startswith(".") for f in filenames):
            out.append(album(root, rel))
    return out


def cover(root, rel):
    path = os.path.join(root, rel)
    images = [f for f in os.listdir(path) if f.lower().endswith((".jpg", ".jpeg", ".png", ".webp")) and not f.startswith(".")]
    images.sort(key=lambda f: (not f.lower().startswith(COVER_NAMES), f))
    if images:
        with open(os.path.join(path, images[0]), "rb") as fh:
            return fh.read()
    for t in tracks(path):
        f = mutagen.File(t)
        if f is None or f.tags is None:
            continue
        if getattr(f, "pictures", None):  # FLAC
            return f.pictures[0].data
        if isinstance(f.tags, ID3):
            pics = f.tags.getall("APIC")
            if pics:
                return pics[0].data
        if isinstance(f, MP4) and f.tags.get("covr"):
            return bytes(f.tags["covr"][0])
    return b""


def inside(root, rel):
    # Refuse anything that isn't a folder under ROOT.
    full = os.path.realpath(os.path.join(root, rel))
    if not full.startswith(os.path.realpath(root) + os.sep) or not os.path.isdir(full):
        raise ValueError("not an album folder: " + rel)
    return rel


def main(argv):
    cmd, root = argv[1], argv[2]
    if cmd == "scan":
        print(json.dumps(scan(root)))
    elif cmd == "album":
        print(json.dumps([album(root, inside(root, d)) for d in argv[3:]]))
    elif cmd == "set":
        genre, dirs = argv[3], [inside(root, d) for d in argv[4:]]
        files = [t for d in dirs for t in tracks(os.path.join(root, d))]
        for t in files:
            set_genre(t, genre)
        print(json.dumps({"tracks": len(files)}))
    elif cmd == "change":
        log_path, genre, dirs = argv[3], argv[4], [inside(root, d) for d in argv[5:]]
        print(json.dumps(set_all(root, log_path, genre, dirs)))
    elif cmd == "undo":
        print(json.dumps(undo(root, argv[3])))
    elif cmd == "cover":
        sys.stdout.buffer.write(cover(root, inside(root, argv[3])))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
