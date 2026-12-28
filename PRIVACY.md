# Coast — privacy

Coast runs on your computer. It has **no accounts, no analytics and no tracking**. It only sends data to the services
below, and only to do what you asked.

| What | Where it goes | When |
|---|---|---|
| Audio of what you say (only the stretches where speech is detected, never silence) | Microsoft MAI-Transcribe, through Vercel AI Gateway | Cloud hearing (default). With "On this PC" hearing, audio never leaves your computer. |
| The text of what you said | Sqwish (to decide whether it was meant for Coast), through Coast's update server | Each sentence |
| Screenshots of your screen, and your request | Anthropic (Claude) and/or Google (Gemini), through Vercel AI Gateway | Only while Coast is doing a task for you |
| One photo from your webcam | Anthropic (Claude), through Vercel AI Gateway | Only when you ask Coast to look through the camera |
| Your Vercel AI Gateway key | Coast's update server, to check that the copy may download updates (the key is not stored there) | Update checks |

- **Live view:** Coast keeps the last 15 seconds of screen frames **in memory only** (never written to disk) so it can see
  what just happened. You can turn it off in Settings.
- **Keys** are stored on your computer, encrypted with Windows' own protection (DPAPI).
- **Logs** stay on your computer. If Google Drive for desktop is installed, a copy is placed in *your own* Google Drive
  folder ("Claude Agent") so you can share it for support if you want.
- What those services do with data is covered by their own policies: Vercel, Microsoft, Anthropic, Google, Sqwish.
