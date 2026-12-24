# Bookcase

A small offline reader for EPUB books and CBZ comics. Plain HTML, CSS and JavaScript with no libraries and no build step.

- The collection is one books folder. Every EPUB and CBZ file inside it, in any subfolder (for example Novels, Comics, Kids), becomes a book. Books are not added or removed by hand: the app shows what is in the folder.
- Connect: every time the app opens it shows Connect your collection until the books folder is connected. Nothing is shown before that.
- Refresh (top right) reads the folder again: new books appear, changed ones are updated, and books whose file has gone are hidden (their reading data is kept in case the file comes back). A book that is moved or renamed keeps its reading data.

- Media server (optional, instead of a folder): the collection can live on a private server. The shelf shows every book on it with its cover; a book with a download mark is not on the device yet. Tap it to download and open it, or use its menu to download it for later. Downloaded books open with no connection, and the app opens straight on the shelf. Remove download in the book's menu frees the space and keeps the book on the shelf with its reading data. Remove all downloads in the top right menu does the same for every downloaded book.
- Home screen views (grid button, top right): large covers (the default), covers on shelves, spines on shelves (blurred cover behind a bold title, thickness from file size), stacked on their sides, one at a time sideways, and one at a time up and down. Each view with rows comes in Small, Medium and Large. Large covers and the one-at-a-time views can show the title and progress under each cover (off by default).
- Drag to move books: mouse drag on a laptop, press and hold then drag on a phone. In large covers and the three shelf views a book can go on any row and in any spot along it, gaps included; an empty row appears below the last one while dragging. Each of these views keeps its own arrangement.
- Select: tap Select, then tap books (or Select all). Drag any selected book to move them all; they land side by side from the spot you choose, in shelf order. Right-click or press and hold a selected book for a menu that acts on all of them: download, remove downloads, restore covers, and export, import or clear reading data. A number after an item is how many of the selected books it applies to. Tap Done to finish.
- Book menu: right-click a book, or press and hold without moving on a phone. Open, choose or restore the cover, export, import or clear that book's reading data.
- Tap a book to read. Tap the right third for the next page, the left third for the previous page, the middle for controls. Swipes work too. On a laptop the controls also appear when the mouse is near the top or bottom edge; the chapter, page and percentage are shown there, so the page itself is all text. After a jump with the slider, Back beside the chapter name returns to where you were.
- Comics: CBZ files (a zip of page images) and EPUBs made of full-page pictures open in a picture reader. Pages show one at a time, or two side by side on a wide screen with the cover on its own. Tap or click the sides to turn pages; pinch, double-tap or double-click to zoom, and drag to move around while zoomed (trackpad pinch works on a Mac). Each comic can read left to right or right to left for manga; the direction is taken from the file when it says. Titles and writers come from a CBZ's ComicInfo.xml if it has one, otherwise from the file name. CBR and PDF are not supported: convert CBR to CBZ by re-zipping its images.
- Words: text can be selected (press and hold on iPhone, double-click or drag on a laptop). For meanings, use the system's own Look Up, which works offline: in the iPhone menu above the selection, or by right-clicking on a Mac.
- Page turning: Pages, or Scroll for one continuous scroll with a trackpad, mouse wheel or finger. Chapters join on as you scroll.
- Per book: reading position, bookmarks (with the first words of the page) and a theme. Reading data can be cleared from the reader's Aa panel.
- Covers: an image with the same name next to a book (`My Comic.jpg` beside `My Comic.cbz`) is its cover; otherwise the book's own cover is used. Tap Edit on the bookcase, then tap a book to choose any image (photo library, camera or file) instead. The book menu and the reader's Aa panel can restore the original.
- Themes: Plain (black, off-white), Neon Rain, Deep Space, Old Realm, Gothic, Noir, Grove. A theme is guessed from the book's title and subject tags when it first appears, and can be changed per book. Background: Black in the Aa panel keeps a theme's fonts and colours on a plain black background, for every book.

## Keyboard

| Key | Action |
| --- | --- |
| Right, Space, Page Down, J | Next page |
| Left, Shift+Space, Page Up, K | Previous page |
| B | Bookmark this page (again to remove) |
| T | Contents and bookmarks |
| + / - | Text size |
| Esc | Close panel, then controls, then back to the bookcase |

The mouse wheel or trackpad also turns pages. In Scroll mode, Up and Down scroll a little and the page keys scroll a screen.

## Where things are stored

With a books folder, your books are not copied. With a media server, only the books you download are copied to the device. Besides those, the app stores only the details: titles, a small cover image, reading positions, bookmarks, themes and shelf order, in the browser's own storage (IndexedDB) on that device. Your book files are never changed.

How the books folder is reached again depends on the browser:

- Chrome and Edge on a laptop remember the folder. When the app opens, Connect asks the browser for permission to read it again with one tap (choose "Allow on every visit" to connect straight away). Refresh reads it again; "Choose a different books folder" in the "..." menu changes it.
- Safari (Mac and iPhone) and Firefox cannot remember a folder after the app closes; no web page can. Connect asks you to choose the books folder each time the app opens, and Refresh chooses it again. Reading data is kept: choosing the folder only gives the app the books again.

With a media server, choose Use a media server on the Connect screen and type its address once. The address is stored on that device only. The app checks the server each time it opens and when you tap Refresh. A download stays when its file changes or goes from the server; when it has changed, the book's menu offers the newer version.

Versions before 2.2 copied each book into the app. The first time the folder is read, each copied book that is also in the folder hands over its reading data and the copy is deleted. A copied book that is not in the folder stays readable from its copy and can be removed from its menu; put it in the folder and tap Refresh to keep its reading data.

- Each device (and each browser, and each address the app is opened from) has its own separate library.
- There is no syncing. To carry progress between phone and laptop, export on one device and import on the other. The three-dots menu exports and imports every book; a book's own menu exports and imports just that book, so other books are never touched. Positions keep whichever is newest; bookmarks are merged. Books are matched by ID, or by title and author. Exporting everything also saves where each book sits on the shelf and the settings: the home screen view, size and titles, and the Aa panel's text size, typeface, background, alignment and page turning, which all books share. A book's theme and a comic's reading direction go with that book. Importing puts it all back, and asks first if this device already has a layout or settings of its own. A layout made on a wide screen is fitted to a narrow one.

The app asks the browser to keep its storage persistent. On iPhone, storage for an app added to the Home Screen is not cleared automatically the way ordinary Safari website data can be.

## Running it

### Laptop

Either of these works:

1. Use the same hosted copy as the phone (below), then in Safari choose File > Add to Dock, or in Chrome choose Install. It then opens as its own app window and works offline.
2. Serve the folder locally: `python3 -m http.server 8791 -d Bookcase` and open http://localhost:8791.

### iPhone

iOS only lets a web page work offline and install like an app when it is loaded once over HTTPS. After that first load it never needs the network again.

1. Put this folder on any static HTTPS host. It contains only the app code: no books and no personal data. Options include GitHub Pages, Cloudflare Pages or Netlify (drag the folder onto their deploy page). The address does not need to be shared with anyone.
2. Open the address in Safari on the iPhone, tap Share, then Add to Home Screen.
3. Launch it from the Home Screen icon. It opens full screen with no browser bars.
4. Choose your books folder, or use a media server. Choosing a folder needs iOS 18.4 or later. Books must be downloaded to the iPhone (On My iPhone, or downloaded in iCloud Drive) to open offline.

From then on it works in flight mode. When the hosted copy changes, the app picks up the new version the next time it is opened with a connection; otherwise it keeps running the copy it has.

Needs iOS 16.4 or later (for the built-in decompression used to read EPUB files).

## Updates

Push changes to `main` and GitHub Pages republishes in a minute or two. Each installed copy picks up the new version by itself:

1. The next time the app is opened with a connection, it starts with the version it already has and downloads the complete new version in the background.
2. The launch after that uses the new version. Old and new files are never mixed.

Covers and reading data are kept through updates. The version number is shown at the top right of the home screen, so you can check which one a device is running. With each change, bump `BC.VERSION` in `js/util.js` and `CACHE` in `sw.js`; devices only download a new version when `sw.js` changes. Anyone else using the same address gets updates the same way.

## Files

| Path | Contents |
| --- | --- |
| `index.html` | Page structure |
| `css/app.css` | Layout, shelves, reader, panels |
| `css/themes.css` | Theme colours, fonts and background effects |
| `js/zip.js` | Reads the zip container of an EPUB |
| `js/comic.js` | Reads CBZ comics and recognises picture-page EPUBs |
| `js/epub.js` | Reads metadata, chapter order, contents and cover |
| `js/db.js` | IndexedDB storage |
| `js/files.js` | Connecting the books folder and finding books in it |
| `js/server.js` | Listing and downloading books from a media server |
| `js/scan.js` | Turns the collection into books and keeps them up to date |
| `js/library.js` | Shelves and drag to reorder |
| `js/reader.js` | Paging, bookmarks, settings panel |
| `js/themes.js` | Theme list and the guess made when a book first appears |
| `js/app.js` | Start-up, connecting, refresh, covers, export and import |
| `sw.js` | Offline cache for the app files |
| `tools/make_icons.py` | Regenerates the PNG icons in `icons/` |

To add a theme: add an entry in `js/themes.js` and a `[data-theme="id"]` block in `css/themes.css`.

## Media server

Any server works if it answers over HTTPS (a page served over HTTPS cannot read from plain HTTP), allows this app's address with CORS, and provides:

- `GET /bookcase`: `{"files": [{"path": "Comics/My Comic.cbz", "size": 123, "modified": 1700000000000}]}`, with `modified` in milliseconds.
- `GET /bookcase/<path>`: the file, with `Range` requests supported and `Content-Range` exposed.

## Limits

- Books with DRM cannot be read. DRM-free EPUB 2 and EPUB 3 files work.
- Book styling is deliberately reduced to keep the reading look consistent: centring, italics, bold and small caps are kept; fonts, colours and margins are replaced by the theme.
- Fixed-layout EPUBs (comics, picture books) are shown as flowing text with images, not page-for-page.
- Pages are counted per chapter, so the page numbers change with screen size and text size. The saved position is a point within the chapter, so it stays on the same passage.
