# Coast

**Your computer, by voice.** Coast is a small Windows app that lives at the top of your screen as a little dot.
Say what you want out loud — *"open Spotify"*, *"close it"*, *"find me a five-star hotel in Paris"* — and it does it:
opens apps and websites, clicks, types, fills in pages. It recognises when you're talking to someone else and stays out of it.

- **Hearing:** Microsoft MAI-Transcribe (cloud, via Vercel AI Gateway), with Parakeet running locally as a backup.
- **Doing:** Claude (Anthropic) and Gemini (Google) with computer use, plus instant shortcuts that need no AI at all.
- **Deciding what's meant for it:** a small trained router (Sqwish).
- **Welcome tour:** a short film of the Amalfi Coast — the coast Coast is named after.

## Install

Download **Coast-Setup.exe** from [Releases](../../releases) and run it. It installs for your user only (no admin),
starts Coast and opens the welcome tour. You need a Vercel AI Gateway key (it starts with `vck_`).

## Build

See [build/README.md](build/README.md). Windows installers are built and signed by GitHub Actions
([.github/workflows/release.yml](.github/workflows/release.yml)).

## Privacy & signing

- [PRIVACY.md](PRIVACY.md) — what Coast sends where.
- [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) — free code signing provided by [SignPath.io](https://about.signpath.io/),
  certificate by [SignPath Foundation](https://signpath.org/).

## License

Code: [MIT](LICENSE). The welcome film, music and fonts keep their own licenses — see
[src/ui/media/CREDITS.txt](src/ui/media/CREDITS.txt) and [src/ui/fonts](src/ui/fonts).
