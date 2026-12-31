# Dovkie Tagger

A page that runs on your Mac and sets the genre on whole albums by drag and
drop, using only the genres listed in `genres.json`.

## Run it

Needs Node 18 or newer, and Python 3 with
[mutagen](https://mutagen.readthedocs.io), the library that reads and writes
the tags.

```bash
pip3 install --user mutagen   # once
npm start                     # then open http://localhost:8090
```

After an update, the running tagger restarts itself, so just reload the page.

It reads and edits the music in `~/Documents/Music`. Set `MUSIC` to use
another folder, and `PORT` to use another port. Back up your music first.

## How it works

- Drag an album onto a genre, or select albums and click a genre. Click an
  artist's name to select all of their albums.
- **Re-scan** reads your Music folder again, to pick up albums you've added,
  removed or retagged in another app.
- Edit `genres.json` to change the list of genres, then reload the page.
- Point at an album and click **Edit** to change its title, artist or year.
  They come from the tags, as Lyrion shows them. MusicBrainz suggests the year
  the album first came out. An artist's albums are listed in order of year. The
  folder can move to match, as `Artist/YYYY - Album`, joining the artist's
  folder if there is one already. It never overwrites an album, and only adds a
  year to folders that have one. Guest artists on single tracks are kept.
- **Crop cover**, in the Edit window, cuts a border off the album's cover. It
  suggests where a white border ends, and you can drag the edges before saving.
  The cropped cover goes into every track, because Lyrion shows that one first,
  and replaces the image in the album folder if there is one.
- If you swap the image in an album folder yourself, the tracks may still hold
  the old cover, and Lyrion shows that one. The Edit window says so, and **Use
  the new cover** puts the folder's image into every track.
- **Undo** puts back what the last change, edit or crop replaced, even after a
  restart. Press it again to go back further, up to 20 changes. Tracks you've
  retagged in another app since are left alone.
- Covers come from an image in the album folder, or one embedded in a track. If
  there's neither, the tagger asks your Lyrion server, if you've set `LMS` to its
  address (such as `LMS=http://192.168.1.20:9000` in a file named `.env`). After
  that, the album is looked up on [MusicBrainz](https://musicbrainz.org)
  and its cover comes from the [Cover Art Archive](https://coverartarchive.org),
  so the artist and album names are sent there. Those covers are only shown on
  the page, and never saved to your music unless you crop them.
- Undo history and online covers are kept in `data/`, or the folder set in `DATA`.
- Albums with no genre, mixed genres, or a genre outside your list are shown
  first.
- It handles FLAC, M4A, AIFF and MP3, and changes only the genre, album,
  artist and year tags, and the covers you crop. A top-level `Radio` folder is
  left alone.
- It only listens on this Mac (127.0.0.1), and only answers its own page.

If a music server such as Lyrion plays these files, rescan its library after
tagging.
