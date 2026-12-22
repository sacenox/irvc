import { useCallback, useEffect, useRef, useState } from "react";
import {
  AudioPresets,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  VideoPresets,
} from "livekit-client";
import type {
  AudioCaptureOptions,
  AudioProcessorOptions,
  Participant,
  ScreenShareCaptureOptions,
  TrackProcessor,
  TrackPublishOptions,
} from "livekit-client";
import { useServer } from "./server";
import type { Settings } from "./settings";
import type { Channel } from "./types";

interface VoiceToken {
  url: string;
  token: string;
  room: string;
}

export function beep(freq: number) {
  const ctx = new AudioContext();
  ctx.resume().catch(() => {});
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  gain.gain.value = 0.1;
  osc.frequency.value = freq;
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.12);
  osc.onended = () => ctx.close();
}

function dbfs(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (const v of buf) sum += v * v;
  return 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-8);
}

interface MicGate {
  processor: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>;
  threshold: { current: number };
  level: () => number;
}

function micGate(): MicGate {
  const threshold = { current: -60 };
  const state = { level: -100 };
  let timer = 0;

  const processor: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: "irvc-mic-gate",
    async init({ track, audioContext }) {
      clearInterval(timer);
      const source = audioContext.createMediaStreamSource(new MediaStream([track]));
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      const gain = audioContext.createGain();
      const dest = audioContext.createMediaStreamDestination();
      source.connect(analyser);
      source.connect(gain);
      gain.connect(dest);
      processor.processedTrack = dest.stream.getAudioTracks()[0];

      const buf = new Float32Array(analyser.fftSize);
      let hold = 0;
      timer = window.setInterval(() => {
        const db = dbfs(analyser, buf);
        state.level = db;
        const now = performance.now();
        if (db >= threshold.current) hold = now + 250;
        gain.gain.value = now < hold ? 1 : 0;
      }, 20);
    },
    async restart(opts) {
      await processor.destroy();
      await processor.init(opts);
    },
    async destroy() {
      clearInterval(timer);
      timer = 0;
      state.level = -100;
    },
  };

  return { processor, threshold, level: () => state.level };
}

export function useMicPreview(settings: Settings, enabled: boolean): () => number {
  const level = useRef(-100);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    if (!enabled) return;
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let raf = 0;
    let cancelled = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) return;
        ctx = new AudioContext();
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: capture(settingsRef.current),
        });
        if (cancelled) {
          mic.getTracks().forEach((t) => t.stop());
          ctx.close();
          return;
        }
        stream = mic;
        ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        ctx.createMediaStreamSource(mic).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        const tick = () => {
          level.current = dbfs(analyser, buf);
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        level.current = -100;
      }
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close();
      level.current = -100;
    };
  }, [enabled, settings.micDeviceId]);

  return useCallback(() => level.current, []);
}

function capture(s: Settings): AudioCaptureOptions {
  return {
    echoCancellation: s.echoCancellation,
    noiseSuppression: s.noiseSuppression,
    autoGainControl: s.autoGainControl,
    voiceIsolation: s.voiceIsolation,
    ...(s.micDeviceId ? { deviceId: s.micDeviceId } : {}),
  };
}

function publish(s: Settings) {
  return { audioPreset: AudioPresets[s.audioPreset] };
}

const screenSharePresets = {
  "720p": ScreenSharePresets.h720fps30,
  "1080p": ScreenSharePresets.h1080fps30,
};
const screenShareLayers = {
  "720p": [VideoPresets.h180, VideoPresets.h360],
  "1080p": [VideoPresets.h360, VideoPresets.h720],
};

function screenShare(s: Settings): [ScreenShareCaptureOptions, TrackPublishOptions] {
  const preset = screenSharePresets[s.screenShareQuality];
  return [
    { audio: true, resolution: preset.resolution },
    {
      screenShareEncoding: preset.encoding,
      screenShareSimulcastLayers: screenShareLayers[s.screenShareQuality],
    },
  ];
}

export interface Share {
  id: string;
  name: string;
  self: boolean;
  track: Track;
}

function sharesOf(room: Room): Share[] {
  const shares: Share[] = [];
  const collect = (p: Participant, self: boolean) => {
    for (const pub of p.trackPublications.values()) {
      if (pub.source === Track.Source.ScreenShare && pub.track?.kind === Track.Kind.Video) {
        shares.push({
          id: `${p.identity}:${pub.trackSid}`,
          name: p.name || p.identity,
          self,
          track: pub.track,
        });
      }
    }
  };
  collect(room.localParticipant, true);
  for (const p of room.remoteParticipants.values()) collect(p, false);
  return shares;
}

export interface Camera {
  id: string;
  name: string;
  self: boolean;
  track: Track;
}

function camerasOf(room: Room): Camera[] {
  const cameras: Camera[] = [];
  const collect = (p: Participant, self: boolean) => {
    for (const pub of p.trackPublications.values()) {
      if (
        pub.source === Track.Source.Camera &&
        pub.track?.kind === Track.Kind.Video &&
        !pub.isMuted
      ) {
        cameras.push({
          id: `${p.identity}:${pub.trackSid}`,
          name: p.name || p.identity,
          self,
          track: pub.track,
        });
      }
    }
  };
  collect(room.localParticipant, true);
  for (const p of room.remoteParticipants.values()) collect(p, false);
  return cameras;
}

function micSignature(s: Settings): string {
  return JSON.stringify([
    s.echoCancellation,
    s.noiseSuppression,
    s.autoGainControl,
    s.voiceIsolation,
    s.audioPreset,
    s.micDeviceId,
  ]);
}

export type VoiceStatus = "idle" | "connecting" | "live" | "error";

export interface VoiceState {
  channelId: number;
  muted: boolean;
  deafened: boolean;
}

export interface Voice {
  channel: Channel | null;
  status: VoiceStatus;
  error: string;
  peers: string[];
  speaking: string[];
  shares: Share[];
  cameras: Camera[];
  sharing: boolean;
  cameraOn: boolean;
  muted: boolean;
  join: (c: Channel) => void;
  leave: () => void;
  toggleMute: () => void;
  toggleCamera: () => void;
  toggleShare: () => void;
  setPeerVolume: (name: string, volume: number) => void;
  micLevel: () => number;
}

export function useVoice(settings: Settings, onVoice?: (state: VoiceState) => void): Voice {
  const server = useServer();
  const [channel, setChannel] = useState<Channel | null>(null);
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [error, setError] = useState("");
  const [peers, setPeers] = useState<string[]>([]);
  const [speaking, setSpeaking] = useState<string[]>([]);
  const [shares, setShares] = useState<Share[]>([]);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [cameraOn, setCameraOn] = useState(false);
  const [muted, setMuted] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLAudioElement[]>([]);
  const genRef = useRef(0);
  const readyRef = useRef(false);
  const settingsRef = useRef(settings);
  const mutedRef = useRef(false);
  const appliedRef = useRef("");
  const gateRef = useRef<MicGate | null>(null);
  const onVoiceRef = useRef(onVoice);
  settingsRef.current = settings;
  mutedRef.current = muted;
  onVoiceRef.current = onVoice;

  if (!gateRef.current) gateRef.current = micGate();
  const gate = gateRef.current;
  gate.threshold.current = settings.gateThreshold;
  const micLevel = useCallback(() => gate.level(), [gate]);

  const leave = useCallback(() => {
    genRef.current++;
    const room = roomRef.current;
    roomRef.current = null;
    appliedRef.current = "";
    readyRef.current = false;
    audioRef.current.forEach((el) => el.remove());
    audioRef.current = [];
    room?.disconnect();
    setChannel(null);
    setStatus("idle");
    setError("");
    setPeers([]);
    setSpeaking([]);
    setShares([]);
    setCameras([]);
    setCameraOn(false);
    setMuted(false);
  }, []);

  const join = useCallback(
    async (c: Channel) => {
      leave();
      const gen = genRef.current;
      const s = settingsRef.current;
      setChannel(c);
      setStatus("connecting");
      try {
        const t = await server.api<VoiceToken>(`/channels/${c.id}/voice`, { method: "POST" });
        if (gen !== genRef.current) return;
        const room = new Room({
          audioCaptureDefaults: capture(s),
          publishDefaults: publish(s),
        });
        roomRef.current = room;
        const sync = () => {
          setPeers([...room.remoteParticipants.values()].map((p) => p.name || p.identity));
          setShares(sharesOf(room));
          setCameras(camerasOf(room));
        };
        room.on(RoomEvent.ParticipantConnected, () => {
          if (readyRef.current && settingsRef.current.joinSound) beep(440);
          sync();
        });
        room.on(RoomEvent.ParticipantDisconnected, () => {
          if (readyRef.current && settingsRef.current.joinSound) beep(660);
          sync();
        });
        room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) =>
          setSpeaking(speakers.map((p) => p.name || p.identity)),
        );
        room.on(RoomEvent.TrackSubscribed, (track) => {
          if (track.kind !== Track.Kind.Audio) return;
          const el = track.attach() as HTMLAudioElement;
          el.muted = settingsRef.current.deafened;
          audioRef.current.push(el);
        });
        for (const ev of [
          RoomEvent.TrackPublished,
          RoomEvent.TrackUnpublished,
          RoomEvent.TrackSubscribed,
          RoomEvent.TrackUnsubscribed,
          RoomEvent.TrackMuted,
          RoomEvent.TrackUnmuted,
          RoomEvent.LocalTrackPublished,
          RoomEvent.LocalTrackUnpublished,
        ]) {
          room.on(ev, sync);
        }
        room.on(RoomEvent.Disconnected, () => {
          if (roomRef.current === room) {
            roomRef.current = null;
            setStatus("error");
            setError("disconnected");
          }
        });
        await room.connect(t.url, t.token);
        if (gen !== genRef.current) {
          room.disconnect();
          return;
        }
        readyRef.current = true;
        const mic = await room.localParticipant.setMicrophoneEnabled(true, capture(s), publish(s));
        if (mic?.audioTrack) await mic.audioTrack.setProcessor(gate.processor);
        if (c.type === "dm") {
          await room.localParticipant
            .setCameraEnabled(true)
            .then(() => setCameraOn(true))
            .catch(() => {});
        }
        if (s.speakerDeviceId) {
          await room.switchActiveDevice("audiooutput", s.speakerDeviceId).catch(() => {});
        }
        appliedRef.current = micSignature(s);
        setStatus("live");
        sync();
      } catch (err) {
        if (gen !== genRef.current) return;
        setStatus("error");
        setError((err as Error).message);
      }
    },
    [leave, gate, server],
  );

  useEffect(() => {
    const room = roomRef.current;
    if (!room || status !== "live" || muted) return;
    const sig = micSignature(settings);
    if (sig === appliedRef.current) return;
    appliedRef.current = sig;
    (async () => {
      const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
      if (pub?.track) await room.localParticipant.unpublishTrack(pub.track);
      const p = await room.localParticipant.setMicrophoneEnabled(
        true,
        capture(settings),
        publish(settings),
      );
      if (p?.audioTrack) await p.audioTrack.setProcessor(gate.processor);
      if (mutedRef.current) await p?.mute();
    })().catch((err) => setError((err as Error).message));
  }, [settings, status, gate, muted]);

  useEffect(() => {
    onVoiceRef.current?.({
      channelId: channel?.id ?? 0,
      muted,
      deafened: settings.deafened,
    });
  }, [channel, muted, settings.deafened]);

  useEffect(() => {
    const room = roomRef.current;
    if (!room || status !== "live" || !settings.speakerDeviceId) return;
    room.switchActiveDevice("audiooutput", settings.speakerDeviceId).catch(() => {});
  }, [settings.speakerDeviceId, status]);

  useEffect(() => {
    audioRef.current.forEach((el) => {
      el.muted = settings.deafened;
    });
  }, [settings.deafened]);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !muted;
    await room.localParticipant.setMicrophoneEnabled(!next);
    setMuted(next);
  }, [muted]);

  const toggleCamera = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !cameraOn;
    await room.localParticipant.setCameraEnabled(next).then(
      () => setCameraOn(next),
      () => setCameraOn(false),
    );
  }, [cameraOn]);

  const toggleShare = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const on = room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
    const [capture, publishOptions] = screenShare(settingsRef.current);
    try {
      await room.localParticipant.setScreenShareEnabled(!on, capture, publishOptions);
    } catch (err) {
      if ((err as Error).name !== "NotAllowedError") setError((err as Error).message);
    }
    setShares(sharesOf(room));
  }, []);

  const setPeerVolume = useCallback((name: string, volume: number) => {
    const room = roomRef.current;
    if (!room) return;
    for (const p of room.remoteParticipants.values()) {
      if ((p.name || p.identity) === name) p.setVolume(volume);
    }
  }, []);

  useEffect(
    () => () => {
      roomRef.current?.disconnect();
    },
    [],
  );

  return {
    channel,
    status,
    error,
    peers,
    speaking,
    shares,
    cameras,
    sharing: shares.some((s) => s.self),
    cameraOn,
    muted,
    join,
    leave,
    toggleMute,
    toggleCamera,
    toggleShare,
    setPeerVolume,
    micLevel,
  };
}
