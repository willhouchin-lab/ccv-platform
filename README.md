# Cambridge Common Voices — Recording Studio 0.9 — Piano

Mobile-first technical prototype on Cloudflare Pages (no build command; output directory `.`). `index.html` is the whole app and `functions/` is the server side of sharing. For local development without sharing, serve the folder at localhost, e.g. `python -m http.server 8000` and open `/?studio`; that simple server does not know `/studio`. A secure context is necessary for microphone access.

1. Import a local uncompressed score-partwise MusicXML file (the supplied Country Roads score has two voices sharing one staff). That score is deliberately not included in this repository/package. For testing, `scores/row-your-boat.musicxml` is always on the Songs page.
2. Select the voice and excerpt, set the tempo in Song settings (80 is a provisional default when no tempo is encoded), and play the notes.
3. Wear headphones and record a guide. The first sung note of the selected voice and measures sounds briefly, followed by the count-in, which plays one bar of the time signature at the first selected measure to listen to and one more to clap along with (6/8 counts six eighth notes, stressed on 1 and 4; with one or two beats per bar, each of these is two bars). The page returns to the score when recording starts, and an optional faint metronome continues in the singer's headphones; it is not mixed into the saved take. The screen shows when to listen and when to clap. The app finds the claps in the finished recording and uses how late they landed to cancel that take's headphone and microphone delay. Bluetooth headphones can be later than one whole click, so claps alone can fit two answers; the app then compares the pitch of the singing with the score to choose. If the claps are unclear, the timing is left unchanged and the app says what it heard. Takes corrected before this check existed are measured again when their score opens, unless they were adjusted by hand. Takes recorded before this feature are not altered. Stopping during the count-in saves nothing and keeps any earlier recording. Stopping while singing keeps the measures that were finished. Listen at any speed, and use Recordings to move a part that sounds early or late. Choose each part in turn to record it. A part can be recorded in sections (see below). Guides and alignment settings are saved in IndexedDB when available, and restored when the song is opened again. Signed-in devices also share them with the team (see "The team's songs"). Download each guide as a backup from Recordings.

The notation uses OpenSheetMusicDisplay 1.9.5 via CDN; internet access is necessary. Playback uses Web Audio and recorded audio uses MediaRecorder and pitch-preserving HTML audio playback for a single guide. The mixer and the singer's screen instead decode every voice and slow it down in the app itself, on the same clock as the piano, because iPhones ignore volume changes on WebM recordings played as media files (WebKit bug 276813). The current cursor mapping uses unique score onsets; validate against real score engraving. This is constant-tempo guided alignment, not automatic rubato alignment. Tempo changes, complex polyphony, compressed MXL, independently timed tracks, accounts and member recording submissions are not implemented. Microphone and browser playback require actual iOS/Android testing. Only use authorized music and test recordings. Do not collect real member data in this prototype.

The timing check in Recordings plays the measures of one recording with every part. A voice is silent outside its own recordings, while the piano and the other voices carry on. Measures where nothing would sound at all get light metronome clicks, for singers too. All guides in a mix still need the same reference tempo. While recording, other recorded voices can be heard wherever their measures overlap the selected ones.

## Recording a part in sections

One part can hold several recordings, each covering its own measures, made on different days. Where two cover the same measure, the newer one is heard and the older one is kept for the rest. A recording that newer ones cover completely is deleted once the new one is stored, but can be brought back straight afterwards. Removing a section, under Recordings, brings back whatever it covered. Each section has its own claps and timing. 

In the code, `takes` holds a list of recordings for each part, oldest first, and `pieces()` works out which stretch of which recording is heard. Recordings saved before sections existed have no `id` and keep their old key in IndexedDB. Publishing adds a device's sections to what is already published, so several people can record sections of one part. The server applies the same newest-wins rule by the time each recording was made (`made`), drops recordings that are covered completely, and drops sections that were removed on the device that recorded them (`retired`). Recordings that are already published are not sent again.

## Two singers on one part

A higher and a lower singer can both record the same part. Once a part has a recording, "Add a second voice" under the music brings up "One voice", "Lower voice" and "Upper voice", which say who is singing next. They stay for a part that already has two voices. A new recording only replaces earlier ones of the same voice, and "One voice" replaces both, after asking. A recording that was made as one voice stands in for whichever voice is missing beside the new one, so nothing has to be recorded or named again. While recording, the second singer can hear the first one: "Other recorded voices" under "Playback", which is on wherever another recording covers the chosen measures. Who sings on a recording can be changed under Recordings, More.

Singers get a third slider, "My Part", from the lower to the upper voice in five steps. It starts in the middle, with both, and is only shown for a part with two voices. In measures where only one voice is recorded, that voice always sounds. The studio has the same choice in the Mixer.

In the code, a recording has `line`: `low`, `high` or nothing. `pieces()` works out what is heard for each voice, `lineAt()` which of the two a stretch is in a measure, and `blendLevel()` how loud. The server's `stillHeard()` follows the same rule.

## Repeats and verses

A song is laid out in the order it is sung, as if every repeat were written out, so that everything else in the app only moves forward. `lib/order.js` reads repeat signs, numbered endings, D.S., D.C., Coda and Fine, and several lines of words under the same notes, and works out an order: a list of rows with a first and last printed measure, a line of words and a name such as "Verse 2". A repeat sign without a start sign goes back to the beginning or to the previous repeat, as in print. Stacked verses without any repeat sign are sung once for each line. After opening a new score, and under "Repeats and verses" in Song settings, the order can be corrected.

`writeOut()` then makes a second copy of the score in that order, with only the words of the current verse, and the app plays and draws that copy. The original file is what is stored, published and fingerprinted. Measures keep their printed numbers, with the verse in front. Positions (`r.a`, `r.b`, a published guide's or assignment's `a` and `b`) count along the sung order.

Each recording on a device keeps the order it was made in, and `SungOrder.place()` finds it again in the current one. A recording has to stay in one piece: where the new order leaves it, the rest is not heard. The published song keeps its order in `order`. Publishing a different one asks first, and sends where every published recording and assignment goes (`moves`). Songs published without an `order` run straight through, as before. A device that has not set an order itself takes over the published one.

Not supported: verses printed as a block of text, small notes for a verse with another rhythm, and nested repeats, which have to be set by hand.

## A refrain is recorded once

Where a part comes back with the same notes, lengths and words, one recording is heard every time. `lib/refrains.js` compares the measures of each part in the sung order. The same printed measures count when at least two in a row are sung again; music that is printed a second time needs four in a row. Capitals and punctuation make no difference. A measure with a recording of its own always plays that one, so recording a refrain again in one verse changes that verse alone. Otherwise the longest recording is used, and of equals the one sung first.

None of this is stored or published. `heard()` works it out from the score and the recordings whenever they play, on singers' phones too. After a correction, a refrain that no longer matches needs its own recording, which the studio says before anything changes, and one that has become the same is filled in by itself. Songs published earlier also gain from it, but only in measures that were silent.

## Corrected scores

Each score file is known by its fingerprint, so an edited file would be another song. "Replace the score" in Song settings makes it take over instead. Opening a file with the title of a song that is already here asks first whether it is a correction.

`lib/corrections.js` lines up the measures of the two versions and finds, for each part, which are the same and where the words, the notes or the length differ. The studio shows this before anything changes. Recordings follow their measures and are cut into pieces where something was added, removed or has to be recorded again. The pieces share one sound file (`cutIn`, `cutOut`). A measure where only the words changed keeps its recording unless the director says otherwise, one with different notes does not, and one with a new length never can. Assignments move along, and one whose measures are all gone is removed.

On a device, every version keeps its own recordings, so opening the older file brings the older state back. `ccv-song-<fingerprint>` in local storage says which song a version belongs to. Singers keep the old version until the corrected one is published. The song then keeps its address and its place in the list. Its manifest has the current `version`, the `earlier` ones and the changed measures that kept their recording (`kept`), and `versions/<fingerprint>.json` leads from a corrected file to its song. A device that still has an older version is told, cannot publish over the corrected one, and can fetch it, which moves its own recordings too.

## The team's songs

The studio opens on a list of songs. Songs, Assignments, Setlists, News and Settings (the address for members, their passcode, team codes; `choir` in the code) are pages at the top, kept in the browser's history. `lib/songs.js` holds the pages and keeps the open song in step with the choir storage.

Every signed-in device saves the open song there: the score, the part names, order, tempo and piano volume, and every recording, published or not. Anyone with a code can open the song on another device and go on. Singers cannot reach this copy, and hear only what is published. In the bucket it is `work/<song>.json` with its files under `drafts/<song>/`, apart from the published `manifests/` and `files/`.

Recording always saves on the device first, so it works without a connection, and the team's copy follows when there is one. The device brings the two copies together: each recording has its own id and all are kept, unless somebody removed one (`retired` in the copy, `ccv-gone-<fingerprint>` on the device). The newest change to a recording's timing wins, and so does the newest change to the settings as a whole. The server only refuses a save that did not start from the current copy (`rev`), and the device then tries again. A corrected score replaces the team's copy, and other devices are asked to move to it before they record. If somebody deletes a song while it is open elsewhere, that device keeps it but does not upload it again until it is opened from the list.

A song that was published before this existed joins the team's songs, with its published recordings, when a signed-in person first opens it. Scores that were opened on a device are also kept there (`ccv-songs` in IndexedDB), so that songs can be opened without their file, a connection or a code.

A song is first called what its score file says. "Rename", in the list under More and in Song settings, gives it another name for the team and for singers at once, without publishing (`PUT drafts/<song>/title`). The name is kept with the settings (`setup.title`), so it also outlasts a corrected score. Earlier names stay in `formerly`, because a corrected file often still has the old one and is recognized by it.

"Unpublish" removes what is published and keeps the team's copy. "Delete song" removes both.

## The singer's screens on every device

Phones come first. From 700 pixels wide and 521 high, which is an iPad or a computer window but no phone, the singer's pages use the width of the screen: lists in two columns, larger words, and the music from edge to edge at a size where about four measures fit, never smaller than on a phone. Wider than high, Play sits between the sliders. Those sizes are written twice in `index.html`, in the styles and as `roomy` for the size of the music, and have to stay the same.

## Moving around with a screen reader

On the singer's side, everything that leads to another screen is a link and everything that does something on the same screen is a button. Every section is under a heading, so JAWS and VoiceOver can jump by link or by heading. The practice screen's headings ("Play", "Speed and sound", "The words" and the verses) are not visible, because the layout already shows them. "Back" also says where it leads. Keep to this when adding to these screens: `choices()` makes the links, and `.sr` hides a heading from view only.

Each link has an address (`wayTo()`), such as `/?open=news` or `/?song=...`, so that it also works in a new tab. `arrive()` reads it and then returns the address bar to `/`.

## The studio screen

The recording screen (`lib/recording.js`) follows a session from top to bottom: the score, the parts with how much of each is recorded, a strip with one box for every measure, then Record and Listen. The measures are chosen by tapping the first and the last one, on the strip or in the score, where they are lit up. Two menus behind the strip hold the choice and appear when they are reached with the keyboard. "Next" suggests up to eight measures that nobody has recorded, and a song opens on those too.

The music shows only the part that is being recorded, in one line that slides past, sized so that about four measures are in view (`lib/line.js`). Measures with few notes are drawn wider, so that this holds through the song; where the words are dense, it can be three. The clef and key stay at the left until the part changes them. The line slides at the average pace of the measures around the marker, and the marker makes up the difference, because quick notes take more room than long ones. Where one line would be too small to read, on a phone or tablet held upright, the measures are stacked in rows, with the row being sung on top. On a phone, everything but the music and Stop steps aside while recording. "Show full score" brings back every part with the piano, and the choice is kept on the device. The notation library draws these views separately, and the full score only while it is shown.

Listen plays the notes, the chosen part or everyone. The Mixer also sets whether it plays the chosen measures, on to the end or the whole song, and whether it repeats. After recording over an earlier recording, "Bring back the earlier one" swaps the two, so that both can be compared; this lasts until the next recording or until the page is closed. Recordings lists each one, with a slider that moves it earlier or later, and downloading and removing under More. Publishing has its own window, opened from the button beside the song's title.

While recording, large words under the music only lead through the count-in ("Listen 1", "Clap 1"). The words of the song are not repeated there.

The pictures beside the words on buttons come from `lib/icons.css`: `data-icon="name"` on an element shows one. The style sheet draws them, so changing a button's text keeps its picture and screen readers read only the words. On the Assignments and Setlists pages the form opens from the button beside the title.

The logo files in `images/` are made from the choir's logo with white lettering. The lettering is dark in `ccv-logo.png` so that it can be read on the light pages.

## Parts and piano accompaniment

Importing a score asks which parts will be recorded and which are accompaniment, and what the recorded parts are called. "Parts and their names" opens the same window later. The app's first guess is that a part named piano, keyboard, organ or accompaniment, or a two-staff keyboard part, is accompaniment, unless it has words. The choice is kept on the device for each score and goes to singers with the song. Renaming a part, or making it accompaniment and back, keeps its recording.

All accompaniment sounds as a piano, whatever instrument it is written for. It plays with the reference, in the headphones while recording (after the count-in, never mixed into the take), with a single guide, in the mixer and alignment check, and on the singer's screen under every "Who I Hear" choice. The notes are scheduled from the score and follow the recorded voices, so slower practice changes neither pitch nor clarity. The piano volume set in the Mixer is published with the song. Dynamics, pedalling and tempo changes in the score are not played.

The sounds in `sounds/piano/` are named by MIDI note number, one for every three semitones, and only those a score needs are downloaded. They come from the Salamander Grand Piano (see `THIRD-PARTY-NOTICES.md`).

## Pitch and echo

The Mixer also has two choices for a whole song: pitch correction towards the notes of the score, a little (`gentle`) or more (`close`), and a little or more echo. Both start off. They are worked out in the browser while a recording plays (`lib/sound.js`), so the recording itself is never changed, and downloads are always as sung. The choices are saved for the team (`tune` and `echo` in the settings) and go to singers when the song is published. They can be changed while the music plays.

Only the slow distance between the voice and its note is corrected: 60% of it for "A little", 92% for "More". Vibrato and slides stay. A note may be sung a little before or after the beat, and in another octave than written. A note more than about one and a half half steps away is left as it was sung. The correction needs a single voice, so it cannot help when two people sing into one recording, or when the piano is heard in it.

The echo is made in the browser too. It is only on the voices, and not in the timing check in Recordings. Other parts that are heard while recording are played as they were sung.

## Addresses

The site answers at `ccvpractice.com` and at `ccv-platform.pages.dev`, with the same storage and the same passcode. A browser keeps its sign-in, the members' passcode and its recordings for each address separately, so a device has to type its code once more at a new address. For the same reason `www.ccvpractice.com` sends everyone on to `ccvpractice.com`, in the first lines of `index.html`; both have to be connected to the Pages project in Cloudflare. The addresses that are copied from the studio carry the address the studio was opened at.

## Sharing with singers

A director signs in with the owner passcode or a personal code, and publishes the open song. The button says how many recordings singers do not have yet, or that they have the latest. The Settings page has the address for members. Opening it shows the singer's screens: choose a song, choose a part, then practice. The singer's own line of music slides past a marker by itself, with the words underneath. Speed and what to hear are two sliders with three stops each, and can be changed while the song plays. What to hear starts on "Only me". The phone remembers the link and the part.

A singer can start anywhere. The music can be swiped, a note tapped, or the thin line above Play tapped, dragged or moved with a screen reader; the button then says "Play from here". While the song plays, the same moves make it go on from the new place. Stop goes back to the place where the singer started, and the end of the song goes back to the beginning. An assignment never leaves its own measures. In the code, `music.place` is that place and `goTo()` changes it.

"Music" and "Words" switch between the notes and a page with only the words, where the line being sung lights up and three dots stand for a bar or more without words. Scrolling the words or tapping a line chooses where to start. The choice is kept on the phone, and the switch is not shown for a song without words.

With the phone held sideways, the music gets most of the screen: the song, part and verse share one thin row, and the large line of words is left out, because the same words are under the notes.

The owner chooses a passcode for members on the Settings page. Members go to the site's address and type it once on each device. The server checks it in `letIn()`, in front of everything that members can read, so anything new for members belongs below that line in `route()`. Capitals and spaces make no difference. People who are signed in to the studio are not asked. The passcode is kept in the bucket (`config/member.json`), never in this repository. Changing it makes every member's device ask again. Until one is chosen, the address opens nothing, except on phones that opened a choir link. That private link was the way in before there was a passcode. The studio no longer shows it, and the ones already sent lead to the site, which then asks for the passcode.

With only one song, the list is skipped. The plain address is the member side for everyone, and the studio is at `/studio` (`/?studio`, in older links, works too). Cloudflare Pages serves `index.html` for both, because there is no `404.html`, and `begin()` looks at the address. Files are therefore asked for from the top of the site (`/lib/...`). "View Member Site" at the top of the studio opens the member side in a new tab; it is shown once a director has signed in, because the server then lets them see what singers see without the passcode. Publishing again adds new sections, and newer recordings take over from older ones measure by measure. Everything else that is published stays. All voices of a song must share one tempo.

An assignment is only a song, a first and last measure, the first words sung there (`starts`), and perhaps a rehearsal day (`rehearsal`) and a note, kept in `config/assignments.json`. It holds no audio, so it always plays the newest published recordings. While there is at least one, the member side opens with the buttons "Assignments" and "All songs". An assignment draws and plays its own measures and nothing else, and says so if the singer's part is not recorded there yet. It has a Repeat switch. A whole song says when its recordings stop before the last sung measure.

Singers see assignments grouped by rehearsal, the nearest first: "For Next Week (Feb 2nd)". `lib/rehearsals.js` makes the groups and headings. Weeks begin on Sunday. The day after a rehearsal, its assignments leave the singers' list; the studio keeps them under "Past rehearsals", where they can get a new day. Assignments without a day come last, under "For Any Time", and if none has a day there are no headings.

The singer's music is drawn without chord names, section names and tempo marks (`plainMusic()`), so that the notes can be larger. Words about how to sing, such as "softly", stay.

A setlist is a performance: a name, perhaps a day, and songs in the order they are sung, kept in `config/setlists.json`. While at least one is coming up, "Setlists" is on the singers' first screen, with a button for each performance that opens only its songs. The day after the performance it leaves the singers' screens, and the studio keeps it under "Past performances". Any song of the team can be on a setlist. Singers see a song there once it is published, and a performance once it has such a song or a file. A setlist can have up to ten files (PDF, JPG, PNG or Word, 25 MB each), such as a PDF with the times and the place. Singers find them above the songs, under "Information", and each opens in a new tab. They are in `attachments/` in the bucket, open only for people who can also see the setlist, and are deleted when they are taken off or the setlist is removed. In the code, `lib/setlists.js` is the studio page and `setlist` is the performance that the singer has open, which is also where Back leads from its songs.

News is a list of messages to the members, each with a title, a text and the time it was posted, kept in `config/news.json`. While there is any, "News" is on the singers' first screen, with the number of messages that this phone has not shown yet; only messages of the last two weeks count as new. All messages are on one page, the latest first. A post can have bold, italic and underlined words, headings, lists, links, pictures and text that is centered, right-aligned or justified. In the code, `lib/news.js` has both the studio page and what singers see.

`lib/writing.js` is the box where posts are written. A post is kept as a list of blocks (`content`), never as HTML, and the server takes over only what it knows, so nothing else can reach a member's phone. Text pasted from Word, Google Docs or a web page keeps this formatting and loses the rest. `body` holds the words alone; posts from before there was formatting have only that. Pictures are made smaller in the browser, which also leaves out where a photo was taken, and are kept under `pictures/`, behind the same passcode as everything else. Each needs a short description for screen readers. Those that no post has any more are deleted.

These pages and their parts look after what singers get:

- **Assignments** asks singers to practice some measures of a published song, with an optional rehearsal day and note. A song can have several. It works on any device, because the song is read from the choir storage, and it shows which parts are recorded for the chosen measures. Assignments can be changed and removed.
- **Setlists** makes performances and puts songs on them. They can be changed and removed. Deleting a song takes it off every setlist, while taking it away from singers keeps its place.
- **News** posts messages to the members. They can be changed, which keeps their date, and removed.
- **Songs** lists every song of the team, and under More who published each part. It is also where a song is taken away from singers or deleted.
- **Settings** has the address of the member site to copy or send, and the passcode for members, which the owner can change.
- **Team codes**, on the same page (owner only) adds the people who record, each with their own code. A code is shown once and only a scrambled copy is stored. Cancelling it, or making a new one, signs out that person's devices at once.

| | Owner passcode | Personal code |
| --- | --- | --- |
| Publish and remove songs, share assignments and setlists, post news, see the members' passcode | yes | yes |
| Set the passcode for members, add and cancel people | yes | no |

Published songs live in a private Cloudflare R2 bucket, never in this repository. The Cloudflare Pages project needs these settings, separately for Production and Preview:

| Setting | Production | Preview |
| --- | --- | --- |
| R2 binding `GUIDES` | `ccv-guides` | `ccv-guides-test` |
| Secret `OWNER_PASSCODE` | the real owner passcode | a different, throwaway one |

Previews are public, so publish only test takes there.

Run the server checks with `node --test tests/*.test.mjs`. To try sharing locally, run `npx wrangler pages dev . --r2 GUIDES --binding OWNER_PASSCODE=...` in this folder.
