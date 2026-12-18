// Logos for the now_playing module: the site a browser is playing, or the app. Monochrome
// Simple Icons paths (CC0), drawn in the UI's white: the wallpaper is the only colour on screen.
import {
  siAudible, siBandcamp, siBrave, siCrunchyroll, siDeezer, siDiscord, siFirefoxbrowser, siGooglechrome,
  siKick, siNetflix, siOpera, siPandora, siPlex, siSoundcloud, siSpotify, siTidal, siTwitch,
  siVlcmediaplayer, siYoutube, siYoutubemusic, siApplemusic, type SimpleIcon,
} from "simple-icons";

const BY_SOURCE: Record<string, SimpleIcon> = {
  youtube: siYoutube,
  youtubemusic: siYoutubemusic,
  twitch: siTwitch,
  spotify: siSpotify,
  soundcloud: siSoundcloud,
  netflix: siNetflix,
  applemusic: siApplemusic,
  music: siApplemusic, // the Apple Music app reports as "music"
  tidal: siTidal,
  deezer: siDeezer,
  bandcamp: siBandcamp,
  pandora: siPandora,
  crunchyroll: siCrunchyroll,
  kick: siKick,
  plex: siPlex,
  audible: siAudible,
  discord: siDiscord,
  vlc: siVlcmediaplayer,
  chrome: siGooglechrome,
  firefox: siFirefoxbrowser,
  brave: siBrave,
  opera: siOpera,
};

/** An inline SVG for a source (site or app id), or null if there's no logo for it. */
export function logoFor(source: string): string | null {
  const icon = BY_SOURCE[source.toLowerCase()];
  return icon ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon.path}"/></svg>` : null;
}
