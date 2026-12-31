"""Reads and writes genre tags for Dovkie Tagger. Needs mutagen (pip3 install --user mutagen).

    python3 tags.py scan ROOT              JSON list of albums (folders with audio) under ROOT
    python3 tags.py album ROOT DIR...      the same, for just these album folders
    python3 tags.py set ROOT GENRE DIR...  sets GENRE on every track in these album folders
    python3 tags.py change ROOT LOG GENRE DIR...
                                           the same, after saving their old genres to the file LOG
    python3 tags.py edit ROOT LOG DIR JSON
                                           changes the title, artist and year of one album, and
                                           moves its folder to match if JSON says so:
                                           {"album": ..., "artist": ..., "year": ..., "move": true}
                                           An empty year leaves the years alone.
    python3 tags.py plan ROOT DIR JSON     says where edit would move the folder
    python3 tags.py undo ROOT LOG          puts back what the change or edit in LOG replaced
    python3 tags.py cover ROOT DIR         the album's cover image, as raw bytes

DIR is relative to ROOT. Only genre, album, artist and year tags are ever written.
"""
import collections, json, os, re, sys
import mutagen
from mutagen.id3 import ID3, TCON, TXXX, Frames
from mutagen.mp4 import MP4, MP4FreeForm

AUDIO = (".flac", ".m4a", ".mp3", ".aif", ".aiff", ".ogg")
SKIP = {"Radio"}  # top-level folders the tagger leaves alone
COVER_NAMES = ("cover", "folder", "front", "album")


def tracks(path):
    return sorted(
        os.path.join(path, f) for f in os.listdir(path)
        if f.lower().endswith(AUDIO) and not f.startswith(".")
    )


def get_genres(path):
    return genres_of(mutagen.File(path))


def genres_of(f):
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


# Where each kind of file keeps the names of an album and its artists.
FIELDS = {
    "album": ("TALB", "\xa9alb", "album"),
    "year": ("TDRC", "\xa9day", "date"),
    "albumsort": ("TSOA", "soal", "albumsort"),
    "albumartist": ("TPE2", "aART", "albumartist"),
    "albumartistsort": ("TSO2", "soaa", "albumartistsort"),
    "albumartistid": ("TXXX:MusicBrainz Album Artist Id", "----:com.apple.iTunes:MusicBrainz Album Artist Id", "musicbrainz_albumartistid"),
    "artist": ("TPE1", "\xa9ART", "artist"),
    "artists": ("TXXX:ARTISTS", "----:com.apple.iTunes:ARTISTS", "artists"),
    "artistsort": ("TSOP", "soar", "artistsort"),
    "artistid": ("TXXX:MusicBrainz Artist Id", "----:com.apple.iTunes:MusicBrainz Artist Id", "musicbrainz_artistid"),
}
# Tags that would keep an old name alive once it changes. Lyrion looks artists
# up by MusicBrainz id before name, so a new name needs the old id gone.
FOLLOWERS = {
    "year": [],
    "album": ["albumsort"],
    "albumartist": ["albumartistsort", "albumartistid"],
    "artist": ["artists", "artistsort", "artistid"],
}


def text_of(f, field):
    if f.tags is None:
        return []
    id3, mp4, vorbis = FIELDS[field]
    if isinstance(f.tags, ID3):
        return [str(x) for fr in f.tags.getall(id3) for x in fr.text]
    return [str(x) for x in f.tags.get(mp4 if isinstance(f, MP4) else vorbis, [])]


def raw_field(f, field):
    """One tag exactly as stored, in a form put_raw_field can put back."""
    if f.tags is None:
        return []
    id3, mp4, vorbis = FIELDS[field]
    if isinstance(f.tags, ID3):
        return [[int(fr.encoding), list(map(str, fr.text))] for fr in f.tags.getall(id3)]
    if isinstance(f, MP4):
        return [[bytes(v).decode("utf-8"), int(v.dataformat)] if isinstance(v, MP4FreeForm) else v for v in f.tags.get(mp4, [])]
    return [[k, v] for k, v in list.__iter__(f.tags) if k.lower() == vorbis]


def put_raw_field(f, field, raw):
    id3, mp4, vorbis = FIELDS[field]
    if isinstance(f.tags, ID3):
        f.tags.delall(id3)
        for encoding, text in raw:
            if id3.startswith("TXXX:"):
                f.tags.add(TXXX(encoding=encoding, desc=id3[5:], text=text))
            else:
                f.tags.add(Frames[id3](encoding=encoding, text=text))
    elif isinstance(f, MP4):
        f.tags.pop(mp4, None)
        if raw:
            f.tags[mp4] = [MP4FreeForm(v[0].encode("utf-8"), v[1]) if isinstance(v, list) else v for v in raw]
    else:
        if vorbis in f.tags:
            del f.tags[vorbis]
        for k, v in raw:
            f.tags.append((k, v))


def put_text(f, field, value):
    if f.tags is None:
        f.add_tags()
    id3, _, vorbis = FIELDS[field]
    put_raw_field(f, field, [[3, [value]]] if isinstance(f.tags, ID3) else [value] if isinstance(f, MP4) else [[vorbis, value]])


def most_common(values):
    counts = collections.Counter(v for v in values if v)
    return counts.most_common(1)[0][0] if counts else ""


VARIOUS = "Various Artists"


def names(files, rel):
    """The album title and artist from the tags, as Lyrion shows them. The folder
    names fill in for missing tags."""
    folder = re.sub(r"^(\d{4}|unknown year) - ", "", os.path.basename(rel), flags=re.I)
    title = most_common("; ".join(text_of(f, "album")).strip() for f in files)
    artist = most_common("; ".join(text_of(f, "albumartist")).strip() for f in files)
    if not artist:
        artists = {"; ".join(text_of(f, "artist")).strip() for f in files} - {""}
        artist = artists.pop() if len(artists) == 1 else VARIOUS if artists else rel.split(os.sep)[0].replace("：", ":")
    return title or folder.replace("：", ":"), artist


def year_of(f):
    found = re.match(r"\d{4}", "".join(text_of(f, "year")[:1]).strip())
    return found.group(0) if found and found.group(0) != "0000" else ""


def years(files, rel):
    """The year if the tracks agree, or "", then the one to sort by. The folder
    name fills in if no track has one."""
    found = [year_of(f) for f in files]
    folder = re.match(r"^(\d{4}) - ", os.path.basename(rel))
    common = most_common(found) or (folder.group(1) if folder else "")
    return ("" if len(set(found) - {""}) > 1 else common), common


def folder_name(name):
    # The same look-alikes the library already uses for characters a folder can't have.
    name = name.replace(":", "：").replace("/", "／").replace("\0", "").strip()
    name = re.sub(r"^\.+", "", name).strip()
    if not name or len(name.encode("utf-8")) > 240:
        raise ValueError("that name can't be used for a folder")
    return name


def same(a, b):
    return os.path.exists(a) and os.path.exists(b) and os.path.samefile(a, b)


def new_home(root, rel, title, artist, year=""):
    """Where the album's folder belongs: Artist/YYYY - Album, or Artist/Album if it
    has no year in its name now. None if it's there already."""
    if len(rel.split(os.sep)) > 2:
        raise ValueError("this album is nested too deep to move its folder")
    prefix = re.match(r"^\d{4} - ", os.path.basename(rel))
    prefix = "" if not prefix else year + " - " if year else prefix.group(0)
    parent = folder_name(artist)
    if parent in SKIP:
        raise ValueError("the %s folder isn't for albums" % parent)
    # Join an existing artist folder even if its capitals differ.
    for d in os.listdir(root):
        if same(os.path.join(root, d), os.path.join(root, parent)):
            parent = d
    new = os.path.join(parent, prefix + folder_name(title))
    if same(os.path.join(root, rel), os.path.join(root, new)):
        return None
    if os.path.lexists(os.path.join(root, new)):
        raise ValueError("there's already a folder called " + new)
    if (new + os.sep).startswith(rel + os.sep):
        raise ValueError("the folder can't move inside itself")
    return new


def moves_for(root, rel, new):
    """The album's move, plus the loose files (such as artist.jpg) of an artist
    folder that it leaves without albums."""
    moves = [[rel, new]]
    old_parent, new_parent = os.path.dirname(rel), os.path.dirname(new)
    if old_parent and old_parent != new_parent:
        rest = [f for f in os.listdir(os.path.join(root, old_parent)) if f not in (".DS_Store", os.path.basename(rel))]
        if not any(os.path.isdir(os.path.join(root, old_parent, f)) for f in rest):
            for f in rest:
                if not os.path.lexists(os.path.join(root, new_parent, f)):
                    moves.append([os.path.join(old_parent, f), os.path.join(new_parent, f)])
    return moves


def move(root, a, b):
    a, b = os.path.join(root, a), os.path.join(root, b)
    if os.path.lexists(b):
        raise ValueError("there's already something at " + os.path.relpath(b, root))
    os.makedirs(os.path.dirname(b), exist_ok=True)
    os.rename(a, b)
    # Tidy away the artist folder if nothing is left in it.
    parent = os.path.dirname(a)
    if os.path.realpath(parent) != os.path.realpath(root) and set(os.listdir(parent)) <= {".DS_Store"}:
        if os.path.exists(os.path.join(parent, ".DS_Store")):
            os.remove(os.path.join(parent, ".DS_Store"))
        os.rmdir(parent)


def plan(root, rel, want, opened):
    # The folder's year only follows the tags when the year is being changed.
    year = want.get("year", "")
    return new_home(root, rel, want["album"], want["artist"], year if year != years(opened, rel)[0] else "")


def edit(root, log_path, rel, want):
    title, artist, year = want["album"], want["artist"], want.get("year", "")
    files = tracks(os.path.join(root, rel))
    opened = [open_audio(t) for t in files]
    old_title, old_artist = names(opened, rel)
    new = plan(root, rel, want, opened) if want.get("move") else None
    log = []
    for t, f in zip(files, opened):
        put = {}
        if title != old_title:
            put["album"] = title
        if artist != old_artist:
            put["albumartist"] = artist
            # Guests keep their credit: only tracks by the old artist change.
            by = "; ".join(text_of(f, "artist")).strip()
            if by.casefold() == old_artist.casefold() and VARIOUS not in (artist, old_artist):
                put["artist"] = artist
        if year and year_of(f) != year:
            put["year"] = year
        touched = [x for k in put for x in [k] + FOLLOWERS[k]]
        log.append({"file": os.path.join(rel, os.path.basename(t)), "set": put, "old": {x: raw_field(f, x) for x in touched}})
    moves = moves_for(root, rel, new) if new else []
    if not moves and not any(t["set"] for t in log):
        return {"tracks": 0, "dir": rel}
    write_log(log_path, {"root": os.path.realpath(root), "edit": {"album": title, "artist": artist}, "dirs": [rel], "moves": moves, "tracks": log})
    count = 0
    for t in log:
        if not t["set"]:
            continue
        f = open_audio(os.path.join(root, t["file"]))
        for field, value in t["set"].items():
            put_text(f, field, value)
            for follower in FOLLOWERS[field]:
                put_raw_field(f, follower, [])
        save(f)
        count += 1
    for a, b in moves:
        move(root, a, b)
    return {"tracks": count, "dir": new or rel}


def undo_moves(root, moves):
    todo = [(a, b) for a, b in moves if os.path.lexists(os.path.join(root, b)) and not same(os.path.join(root, a), os.path.join(root, b))]
    for a, _ in todo:
        if os.path.lexists(os.path.join(root, a)):
            raise ValueError("there's already something at " + a)
    for a, b in reversed(todo):
        move(root, b, a)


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
    undo_moves(root, log.get("moves", []))
    restored, skipped, failed = 0, 0, []
    for t in log["tracks"]:
        path = os.path.join(root, t["file"])
        try:
            if "edit" in log and not t["set"]:
                continue
            inside(root, os.path.dirname(t["file"]))
            # Leave tracks alone if they're gone, or were retagged elsewhere since.
            if "edit" in log:
                f = open_audio(path) if os.path.isfile(path) else None
                if f is None or any(text_of(f, k) != [v] for k, v in t["set"].items()):
                    skipped += 1
                    continue
                for field, raw in t["old"].items():
                    put_raw_field(f, field, raw)
                save(f)
                restored += 1
                continue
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
    opened = []
    for t in files:
        try:
            opened.append(open_audio(t))
            found = [g.strip() for g in genres_of(opened[-1])]
        except Exception as e:
            raise ValueError("can't read %s (%s)" % (os.path.relpath(t, root), e))
        found = [g for g in found if g and g.lower() != "no genre"]
        genres.add(found[0] if found else "")
    title, artist = names(opened, rel)
    year, sort_year = years(opened, rel)
    return {
        "dir": rel,
        "artist": artist,
        "album": title,
        "year": year,  # "" means none, or that the tracks disagree
        "years": sorted({year_of(f) for f in opened} - {""}),
        "sortYear": sort_year,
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
    elif cmd == "edit":
        log_path, rel, want = argv[3], inside(root, argv[4]), json.loads(argv[5])
        print(json.dumps(edit(root, log_path, rel, want)))
    elif cmd == "plan":
        rel, want = inside(root, argv[3]), json.loads(argv[4])
        opened = [open_audio(t) for t in tracks(os.path.join(root, rel))]
        print(json.dumps({"folder": plan(root, rel, want, opened)}))
    elif cmd == "undo":
        print(json.dumps(undo(root, argv[3])))
    elif cmd == "cover":
        sys.stdout.buffer.write(cover(root, inside(root, argv[3])))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
