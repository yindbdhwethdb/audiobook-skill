// Generated from catalog.json — regenerate both when adding books
// (templates/scripts/make_catalog.py). Contains storage IDs: keep the
// real catalog out of public repos.
export default {
  "network": "Audiobooks",
  "books": [
    {
      "id": "example-book",
      "column": "Fiction",
      "title": "Example Book",
      "author": "Example Author",
      "voice": "Example Voice",
      "voiceDescription": "Example English narrator (AI voice)",
      "platform": "Example Platform",
      "language": "en_GB",
      "encoding": "MP3 48 kbps mono 24 kHz",
      "description": "Chapter-by-chapter AI narration. Private sharing to known people. Replace this example catalog with your own; never commit real Drive file IDs to a public repo.",
      "chapters": [
        {
          "n": 1,
          "title": "Chapter one",
          "file": "01-chapter-one-example-voice-20260101-1200-48kbps.mp3",
          "key": "books/example-book/chapters/01-chapter-one-example-voice-20260101-1200-48kbps.mp3",
          "durationSecs": 1680,
          "bytes": 10080000,
          "createdAt": "2026-01-01T12:00:00+00:00",
          "driveFileId": "REPLACE_WITH_DRIVE_FILE_ID_1"
        },
        {
          "n": 2,
          "title": "Chapter two",
          "file": "02-chapter-two-example-voice-20260101-1230-48kbps.mp3",
          "key": "books/example-book/chapters/02-chapter-two-example-voice-20260101-1230-48kbps.mp3",
          "durationSecs": 1800,
          "bytes": 10800000,
          "createdAt": "2026-01-01T12:30:00+00:00",
          "driveFileId": "REPLACE_WITH_DRIVE_FILE_ID_2"
        }
      ]
    }
  ]
};
