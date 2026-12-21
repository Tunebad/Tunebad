"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTunebad } from "../TunebadApp";
import { useYouTubeJob } from "@/hooks/useYouTubeJob";
import { useUnloadGuard } from "@/hooks/useUnloadGuard";
import { validateMediaUrl, validateSpotifyUrl } from "@/lib/media-url";
import { delayDivisions } from "@/lib/audio/delay";
import { useI18n } from "@/lib/i18n";
import { CheckRow } from "@/components/ui/CheckRow";
import { SetupNotice } from "./SetupNotice";
import { PlaylistBatch } from "./PlaylistBatch";
import type { PlaylistItem } from "@/hooks/usePlaylistBatch";
import {
  QualityPicker,
  ResolutionPicker,
  FormatPicker,
  VIDEO_FORMAT_OPTION,
  type Quality,
  type Resolution,
  type OutputFormat,
} from "./QualityPicker";

const LINK_FORMATS = [
  { value: "mp3" as const, label: "MP3", hintKey: "converter.formatHintSmallFile" as const },
  { value: "wav" as const, label: "WAV", hintKey: "converter.formatHintSampleExact" as const },
  { value: "m4a" as const, label: "M4A", hintKey: "converter.formatHintM4a" as const },
  { value: "opus" as const, label: "OPUS", hintKey: "converter.formatHintOpus" as const },
  VIDEO_FORMAT_OPTION,
];

const AUDIO_MIME_BY_FORMAT: Partial<Record<OutputFormat, string>> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  opus: "audio/opus",
};

/** "1:30" or "90" -> whole seconds; null when the text isn't a valid time. */
function parseTimestamp(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  const match = /^(\d{1,3}):([0-5]?\d)$/.exec(text);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

const DEFAULT_AUDIO_QUALITY: Quality = "320";
const DEFAULT_VIDEO_RESOLUTION: Resolution = "1080";

export function YouTubeDownloader() {
  const { requestAnalysis, lastAnalysis, showView } = useTunebad();
  const { state, start, reset } = useYouTubeJob();
  const { t } = useI18n();
  const [url, setUrl] = useState("");
  // /converter?url=<link> pre-fills the field — the TuneBad extension's
  // "YouTube -> MP3" handoff button lands here with the tab's video URL.
  // Only ever a prefill: nothing auto-starts, the user still hits Convert.
  useEffect(() => {
    const shared = new URLSearchParams(window.location.search).get("url");
    if (shared && validateMediaUrl(shared)) setUrl(shared);
  }, []);
  const [bitrate, setBitrate] = useState<Quality>(DEFAULT_AUDIO_QUALITY);
  const [resolution, setResolution] = useState<Resolution>(DEFAULT_VIDEO_RESOLUTION);
  const [format, setFormat] = useState<OutputFormat>("mp3");
  const [trimSilence, setTrimSilence] = useState(true);
  const [autoAnalyze, setAutoAnalyze] = useState(true);
  const [sectionOn, setSectionOn] = useState(false);
  const [sectionFrom, setSectionFrom] = useState("");
  const [sectionTo, setSectionTo] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const handoff = useRef<AbortController | null>(null);
  const [handoffFailed, setHandoffFailed] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  const [autoAnalyzedName, setAutoAnalyzedName] = useState<string | null>(null);
  const autoAnalyzedJobRef = useRef<string | null>(null);

  // Playlist mode: a URL containing list= offers a "convert whole playlist"
  // affordance instead of forcing the single-video flow. A plain watch?v=
  // (even with list= present) still defaults to single unless the user
  // explicitly opts into batch mode via that affordance — keeps the common
  // case (pasting a video link from within a playlist) predictable.
  const [playlistMode, setPlaylistMode] = useState(false);
  const [playlistLoading, setPlaylistLoading] = useState(false);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [playlistItems, setPlaylistItems] = useState<PlaylistItem[] | null>(null);
  const [playlistBatchConfig, setPlaylistBatchConfig] = useState<{ format: OutputFormat; quality: string } | null>(null);

  const busy = state.phase === "starting" || state.phase === "working";
  useUnloadGuard(busy);
  const isVideo = format === "mp4";
  const hasPlaylistParam = /[?&]list=/.test(url);
  const spotify = validateSpotifyUrl(url);
  const isSpotify = Boolean(spotify);
  const quality = isVideo ? resolution : bitrate;
  const locked = busy || playlistLoading;
  const invalidateResult = () => {
    handoff.current?.abort();
    setHandingOff(false);
    setHandoffFailed(false);
    reset();
    setInputError(null);
    setAutoAnalyzedName(null);
  };

  useEffect(() => {
    // Any URL edit invalidates a previously enumerated playlist / toggle.
    setPlaylistMode(false);
    setPlaylistItems(null);
    setPlaylistBatchConfig(null);
    setPlaylistError(null);
  }, [url]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (locked) return;
    invalidateResult();

    if (isSpotify) {
      setInputError(null);
      setPlaylistError(null);
      setPlaylistItems(null);
      setPlaylistLoading(true);
      // Spotify tracks are audio only (matched + downloaded from YouTube) —
      // if mp4 happens to be selected, fall back to mp3 for this batch.
      const batchFormat: OutputFormat = format === "mp4" ? "mp3" : format;
      void (async () => {
        try {
          const response = await fetch("/api/spotify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok || !Array.isArray(payload.items)) {
            setPlaylistError(payload.error || t("ytDownloader.couldNotStart"));
            return;
          }
          const spotifyItems: PlaylistItem[] = payload.items.map(
            (item: { title: string; artist: string }, index: number) => ({
              kind: "spotify" as const,
              id: `spotify-${index}`,
              title: item.title,
              artist: item.artist,
            }),
          );
          setPlaylistItems(spotifyItems);
          setPlaylistBatchConfig({ format: batchFormat, quality: bitrate });
        } catch {
          setPlaylistError(t("ytDownloader.couldNotReachServer"));
        } finally {
          setPlaylistLoading(false);
        }
      })();
      return;
    }

    if (playlistMode) {
      setInputError(null);
      setPlaylistError(null);
      setPlaylistItems(null);
      setPlaylistLoading(true);
      void (async () => {
        try {
          const response = await fetch("/api/youtube/playlist", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok || !Array.isArray(payload.items)) {
            setPlaylistError(payload.error || t("ytDownloader.couldNotStart"));
            return;
          }
          const youtubeItems: PlaylistItem[] = payload.items.map((item: { id: string; title: string | null }) => ({
            kind: "youtube" as const,
            id: item.id,
            title: item.title,
          }));
          setPlaylistItems(youtubeItems);
          setPlaylistBatchConfig({ format, quality });
        } catch {
          setPlaylistError(t("ytDownloader.couldNotReachServer"));
        } finally {
          setPlaylistLoading(false);
        }
      })();
      return;
    }

    const validated = validateMediaUrl(url);
    if (!validated) {
      setInputError(t("ytDownloader.linkError"));
      return;
    }

    // Optional "only a section" trim: parse m:ss (or plain seconds), require
    // end after start. Values become integers here; the server re-validates.
    let section: { start: number; end: number } | null = null;
    if (sectionOn && !isVideo) {
      const from = parseTimestamp(sectionFrom);
      const to = parseTimestamp(sectionTo);
      if (from == null || to == null || to <= from || to > 5400) {
        setInputError(t("converter.sectionInvalid"));
        return;
      }
      section = { start: from, end: to };
    }

    setInputError(null);
    autoAnalyzedJobRef.current = null;
    setAutoAnalyzedName(null);
    void start(validated.url, quality, format, trimSilence, section);
  };

  useEffect(() => () => handoff.current?.abort(), []);

  const analyzeDownloaded = async (jobId: string, title: string | null, switchView = false) => {
    handoff.current?.abort();
    const controller = new AbortController();
    handoff.current = controller;
    setHandingOff(true);
    setHandoffFailed(false);
    try {
      const response = await fetch(`/api/youtube/${jobId}/file`, { signal: controller.signal });
      if (!response.ok) throw new Error("Audio unavailable");
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      if (!blob.size || /^(text\/|application\/json)/i.test(blob.type)) throw new Error("Invalid audio");
      const type = AUDIO_MIME_BY_FORMAT[format] || blob.type;
      const name = `${title || "tunebad-download"}.${format}`;
      requestAnalysis([new File([blob], name, { type })], { switchView });
      if (!switchView) setAutoAnalyzedName(name);
    } catch {
      if (!controller.signal.aborted) setHandoffFailed(true);
    } finally {
      if (!controller.signal.aborted) setHandingOff(false);
    }
  };

  useEffect(() => {
    if (state.phase !== "done") return;
    if (isVideo) return;
    if (!autoAnalyze) return;
    if (autoAnalyzedJobRef.current === state.jobId) return;
    autoAnalyzedJobRef.current = state.jobId;
    void analyzeDownloaded(state.jobId, state.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, autoAnalyze]);

  const analysisReady = Boolean(autoAnalyzedName) && lastAnalysis?.name === autoAnalyzedName;
  const analysisPending = Boolean(autoAnalyzedName) && !analysisReady;

  // Wakes a sleeping Render free-tier remote downloader as soon as this card
  // is visible, so it's warm by the time the user submits a link. No-op if
  // no remote downloader is configured (the route returns 204 either way).
  // The ref keeps this to one ping per mount — without it, StrictMode's
  // double-invoked effect fires it twice on every dev mount.
  const wakePingedRef = useRef(false);
  useEffect(() => {
    if (wakePingedRef.current) return;
    wakePingedRef.current = true;
    void fetch("/api/youtube/wake").catch(() => {});
  }, []);

  return (
    <article className="utility-card converter-card">
      <div className="tool-heading">
        <div>
          <h3>{t("ytDownloader.title")}</h3>
          <p>{t("ytDownloader.subtitle")}</p>
        </div>
      </div>

      <form className="converter-form" onSubmit={onSubmit}>
        <label>
          {t("ytDownloader.trackUrl")}
          <input
            type="url"
            placeholder={t("ytDownloader.urlPlaceholder")}
            value={url}
            onChange={(event) => {
              invalidateResult();
              setUrl(event.target.value);
            }}
            disabled={locked}
          />
        </label>
        {hasPlaylistParam && !isSpotify ? (
          <CheckRow checked={playlistMode} onChange={(next) => { invalidateResult(); setPlaylistMode(next); }} disabled={busy || playlistLoading}>
            {t("ytDownloader.playlistConvertAll")}
          </CheckRow>
        ) : null}
        <FormatPicker
          disabled={locked}
          value={isSpotify && isVideo ? "mp3" : format}
          onChange={(next) => { invalidateResult(); setFormat(next); }}
          formats={isSpotify ? LINK_FORMATS.filter((option) => option.value !== "mp4") : LINK_FORMATS}
        />
        {isVideo && !isSpotify ? (
          <ResolutionPicker disabled={locked} value={resolution} onChange={(next) => { invalidateResult(); setResolution(next); }} />
        ) : format === "mp3" || (isSpotify && isVideo) ? (
          <QualityPicker disabled={locked} value={bitrate} onChange={(next) => { invalidateResult(); setBitrate(next); }} />
        ) : null}
        {/* Honesty over marketing: competitors sell "320kbps" upscaled from
            ~128-160kbps streams; we say what the numbers really mean. */}
        {!isSpotify && !isVideo ? <p className="source-quality-note">{t("converter.sourceQualityNote")}</p> : null}
        {isSpotify ? null : isVideo || playlistMode ? null : (
          <>
            <CheckRow checked={trimSilence} onChange={(next) => { invalidateResult(); setTrimSilence(next); }} disabled={locked}>
              {t("converter.autoTrim")}
            </CheckRow>
            <CheckRow checked={autoAnalyze} onChange={setAutoAnalyze} disabled={locked}>
              {t("ytDownloader.autoAnalyze")}
            </CheckRow>
            <CheckRow checked={sectionOn} onChange={(next) => { invalidateResult(); setSectionOn(next); }} disabled={locked}>
              {t("converter.sectionToggle")}
            </CheckRow>
            {sectionOn ? (
              <div className="section-inputs">
                <input
                  type="text"
                  inputMode="numeric"
                  className="section-input font-mono"
                  aria-label={t("converter.sectionFrom")}
                  placeholder={t("converter.sectionFrom")}
                  value={sectionFrom}
                  onChange={(event) => { invalidateResult(); setSectionFrom(event.target.value); }}
                  disabled={locked}
                />
                <input
                  type="text"
                  inputMode="numeric"
                  className="section-input font-mono"
                  aria-label={t("converter.sectionTo")}
                  placeholder={t("converter.sectionTo")}
                  value={sectionTo}
                  onChange={(event) => { invalidateResult(); setSectionTo(event.target.value); }}
                  disabled={locked}
                />
              </div>
            ) : null}
          </>
        )}
        <button className="convert-button" type="submit" disabled={busy || playlistLoading || !url.trim()}>
          {playlistLoading
            ? t("ytDownloader.loading")
            : busy
              ? t("ytDownloader.loading")
              : isSpotify
                ? t("ytDownloader.spotifyConvert")
                : playlistMode
                  ? t("ytDownloader.playlistConvertAll")
                  : t("converter.convertTo", { format: format.toUpperCase() })}
        </button>
      </form>

      {inputError ? (
        <div className="status-box" data-tone="warning" role="status">
          <strong>{t("ytDownloader.linkErrorTitle")}</strong>
          <span>{inputError}</span>
        </div>
      ) : playlistError ? (
        <div className="status-box" data-tone="warning" role="status">
          <strong>{t("ytDownloader.linkErrorTitle")}</strong>
          <span>{playlistError}</span>
        </div>
      ) : playlistLoading ? (
        <div className="status-box" role="status">
          <strong>{isSpotify ? t("ytDownloader.spotifyDetected") : t("ytDownloader.playlistDetected")}</strong>
          <span>{t("ytDownloader.startingMessage")}</span>
        </div>
      ) : playlistItems && playlistBatchConfig ? (
        <div className="status-box" role="status">
          <strong>{isSpotify ? t("ytDownloader.spotifyDetected") : t("ytDownloader.playlistDetected")}</strong>
          <span>{t("ytDownloader.playlistTracks", { count: playlistItems.length })}</span>
          <PlaylistBatch items={playlistItems} format={playlistBatchConfig.format} quality={playlistBatchConfig.quality} />
        </div>
      ) : isSpotify ? (
        <div className="status-box" role="status">
          <strong>{t("ytDownloader.spotifyDetected")}</strong>
          <span>{t("ytDownloader.spotifyNote")}</span>
        </div>
      ) : state.phase === "idle" ? (
        <div className="status-box" role="status">
          <strong>{t("ytDownloader.idleTitle")}</strong>
          <span>{isVideo ? t("ytDownloader.videoNote") : t("ytDownloader.idleMessage")}</span>
        </div>
      ) : state.phase === "starting" ? (
        <div className="status-box" role="status">
          <strong>{t("ytDownloader.startingTitle")}</strong>
          <span>{t("ytDownloader.startingMessage")}</span>
        </div>
      ) : state.phase === "working" ? (
        <div className="status-box" role="status">
          <strong>{state.status === "converting" ? t("ytDownloader.converting") : t("ytDownloader.downloading")}</strong>
          <span>
            {state.title || t("ytDownloader.fetchingAudio")} — {Math.round(state.progress)}%
            <span className="progress-track" aria-hidden="true">
              <span className="progress-fill" style={{ width: `${Math.max(2, state.progress)}%` }}></span>
            </span>
          </span>
        </div>
      ) : state.phase === "done" ? (
        <div className="status-box" data-tone="success" role="status">
          <strong>{t("ytDownloader.readyTitle")}</strong>
          <span>
            {t("ytDownloader.readyMessage", { title: state.title || t("ytDownloader.defaultTitle") })}
            <span className="inline-actions">
              <a className="download-ready-link" href={`/api/youtube/${state.jobId}/file`}>
                {t("ytDownloader.downloadFormat", { format: format.toUpperCase() })}
              </a>
              {isVideo ? null : (
                <button
                  className="text-button"
                  type="button"
                  disabled={handingOff}
                  onClick={() => void analyzeDownloaded(state.jobId, state.title, true)}
                >
                  {handingOff ? t("ytDownloader.analyzing") : t("ytDownloader.analyzeTrack")}
                </button>
              )}
              <button className="text-button" type="button" onClick={invalidateResult}>
                {t("ytDownloader.newDownload")}
              </button>
            </span>
          </span>
          {handoffFailed ? <span role="alert">{t("ytDownloader.couldNotFetchAudio")}</span> : null}
          {isVideo ? null : analysisPending ? <span className="autoflow-chip">{t("ytDownloader.analyzing")}</span> : null}
          {!isVideo && analysisReady && lastAnalysis ? (
            <span className="autoflow-chip">
              <span>
                <strong>{Math.round(lastAnalysis.bpm)} BPM</strong> · <strong>{lastAnalysis.key}</strong> ·{" "}
                <strong>{lastAnalysis.camelot}</strong>
              </span>
              {(() => {
                const { divisions, reverbPresets } = delayDivisions(lastAnalysis.bpm);
                const quarter = divisions.find((d) => d.label === "1/4");
                const eighth = divisions.find((d) => d.label === "1/8");
                const smallRoom = reverbPresets.find((p) => p.name === "Small Room");
                return (
                  <span>
                    {quarter ? t("ytDownloader.quarterDelay", { ms: quarter.normal.ms }) : ""}
                    {eighth ? t("ytDownloader.eighthDelay", { ms: eighth.normal.ms }) : ""}
                    {smallRoom
                      ? t("ytDownloader.smallRoomReverb", { pre: smallRoom.preDelayMs, decay: smallRoom.decayMs })
                      : ""}
                  </span>
                );
              })()}
              <span className="inline-actions">
                <button className="text-button" type="button" onClick={() => showView("delay")}>
                  {t("ytDownloader.openDelayTool")}
                </button>
                <button className="text-button" type="button" onClick={() => showView("analysis")}>
                  {t("ytDownloader.fullAnalysis")}
                </button>
              </span>
            </span>
          ) : null}
        </div>
      ) : state.phase === "setup" ? (
        <SetupNotice code={state.code} />
      ) : state.phase === "waking" ? (
        <div className="status-box" data-tone="warning" role="status">
          <strong>{t("ytDownloader.serverWakingTitle")}</strong>
          <span>{t("ytDownloader.serverWaking")}</span>
        </div>
      ) : (
        <div className="status-box" data-tone="warning" role="status">
          <strong>{t("ytDownloader.downloadFailedTitle")}</strong>
          <span>{state.message}</span>
        </div>
      )}
    </article>
  );
}
