import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, FormEvent, SetStateAction } from "react";
import { apiFetch } from "../services/api";
import { getExpiredIncomingFileIds, isCompleteIncomingFile, retainRecentSharedFiles, validateSharedFileMetadata } from "./callFileTransfer";
import { attachVideoStream, getMediaAccessError, stopMediaStream } from "./callMedia";
import { createAndSendOffer, getCallElapsedSeconds, MAX_ICE_RESTART_ATTEMPTS, shouldAttemptIceRestart, shouldAutoJoinMeeting } from "./callRecovery";
import { isParticipantFeatureBlocked } from "./callPermissions";
import { createAudioActivityMonitor } from "./callSpeaking";
import { getSafeIceServers, hasTurnRelay } from "./callIceConfiguration";

type Participant = { userId: string; name: string; joinedAt: string; handRaised: boolean; muted: boolean; cameraOff: boolean };
type Meeting = { id: string; title: string; hostId: string; startedAt: number; locked?: boolean; host?: boolean; participants: Participant[]; chat?: ChatMessage[]; signalCursor?: number; coHostUserIds?: string[]; chatRestricted?: boolean; screenSharingRestricted?: boolean; screenSharingUserIds?: string[] };
type CallControlAction = "LOCK" | "UNLOCK" | "REMOVE" | "END" | "ASSIGN_COHOST" | "REVOKE_COHOST" | "RESTRICT_CHAT" | "ALLOW_CHAT" | "RESTRICT_SCREEN_SHARING" | "ALLOW_SCREEN_SHARING";
type ChatMessage = { id: string; userId: string; name: string; text: string; createdAt: string };
type Signal = { seq: number; fromUserId: string; kind: string; payload: any };
type SharedFile = { id: string; name: string; url: string; size: number; from: string };
type IncomingFile = { name: string; mime: string; size: number; from: string; chunks: BlobPart[]; received: number; startedAt: number };
const fallbackIceServers = getSafeIceServers([], import.meta.env.VITE_STUN_URL || "stun:stun.l.google.com:19302");

export default function CallsPage({ token, userId, userName }: { token: string; userId: string; userName: string }) {
  const initialRoom = new URLSearchParams(window.location.search).get("meeting") ?? "";
  const [meetingCode, setMeetingCode] = useState(initialRoom);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [localSpeaking, setLocalSpeaking] = useState<boolean | null>(null);
  const [speakingByUser, setSpeakingByUser] = useState<Record<string, boolean | null>>({});
  const [turnRelayAvailable, setTurnRelayAvailable] = useState(false);
  const [iceConfigLoaded, setIceConfigLoaded] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<"user" | "environment">("user");
  const [connectionStates, setConnectionStates] = useState<Record<string, string>>({});
  const [sharedFiles, setSharedFiles] = useState<SharedFile[]>([]);
  const isCallModerator = Boolean(meeting?.host || meeting?.coHostUserIds?.includes(userId));
  const participantChatBlocked = isParticipantFeatureBlocked(Boolean(meeting?.chatRestricted), isCallModerator);
  const participantScreenSharingBlocked = isParticipantFeatureBlocked(Boolean(meeting?.screenSharingRestricted), isCallModerator);
  const localVideo = useRef<HTMLVideoElement>(null);
  const peerConnections = useRef(new Map<string, RTCPeerConnection>());
  const dataChannels = useRef(new Map<string, RTCDataChannel>());
  const incomingFiles = useRef(new Map<string, IncomingFile>());
  const incomingCleanupTimers = useRef(new Map<string, number>());
  const sendingFile = useRef(false);
  const sharedFilesRef = useRef<SharedFile[]>([]);
  sharedFilesRef.current = sharedFiles;
  const pendingCandidates = useRef(new Map<string, RTCIceCandidateInit[]>());
  const localStreamRef = useRef<MediaStream | null>(null);
  const displayStreamRef = useRef<MediaStream | null>(null);
  const cursor = useRef(0);
  const seenSignals = useRef(new Set<number>());
  const resetSignalCursor = (after = 0) => { cursor.current = after; seenSignals.current.clear(); };
  const initialJoinAttempted = useRef(false);
  const recoveringPeers = useRef(new Set<string>());
  const recoveryTimers = useRef(new Map<string, number>());
  const iceRestartAttempts = useRef(new Map<string, number>());
  const iceServersRef = useRef<RTCIceServer[]>(fallbackIceServers);
  const linkCopiedTimer = useRef<number | null>(null);
  const clearIncomingFile = (id: string) => {
    incomingFiles.current.delete(id);
    const timer = incomingCleanupTimers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    incomingCleanupTimers.current.delete(id);
  };

  const clearPeerRecovery = (remoteUserId: string) => {
    const timer = recoveryTimers.current.get(remoteUserId);
    if (timer !== undefined) window.clearTimeout(timer);
    recoveryTimers.current.delete(remoteUserId);
    recoveringPeers.current.delete(remoteUserId);
    iceRestartAttempts.current.delete(remoteUserId);
  };

  const closePeerConnection = (remoteUserId: string) => {
    clearPeerRecovery(remoteUserId);
    const channel = dataChannels.current.get(remoteUserId);
    if (channel) {
      channel.onopen = null;
      channel.onclose = null;
      channel.onerror = null;
      channel.onmessage = null;
      if (channel.readyState !== "closed") channel.close();
    }
    const peer = peerConnections.current.get(remoteUserId);
    if (peer) {
      peer.onicecandidate = null;
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      peer.ondatachannel = null;
      peer.onicecandidateerror = null;
      if (peer.connectionState !== "closed") peer.close();
    }
    peerConnections.current.delete(remoteUserId);
    dataChannels.current.delete(remoteUserId);
    pendingCandidates.current.delete(remoteUserId);
  };

  useEffect(() => {
    if (!meeting?.id || !localStream) return;
    let active = true;
    const element = localVideo.current;
    void attachVideoStream(element, localStream).then((started) => {
      if (active && localStream && !started) setError("Camera is active, but the local preview could not start. Leave and rejoin the call to retry.");
    });
    return () => {
      active = false;
      if (element?.srcObject === localStream) element.srcObject = null;
    };
  }, [localStream, meeting?.id]);
  useEffect(() => {
    if (!meeting) return;
    const updateDuration = () => setSeconds(getCallElapsedSeconds(meeting.startedAt));
    updateDuration();
    const interval = window.setInterval(updateDuration, 1000);
    return () => window.clearInterval(interval);
  }, [meeting?.id, meeting?.startedAt]);

  useEffect(() => {
    if (!meeting || !localStream) { setLocalSpeaking(null); return; }
    const cleanup = createAudioActivityMonitor(localStream, setLocalSpeaking);
    if (!cleanup) setLocalSpeaking(null);
    return cleanup ?? undefined;
  }, [localStream, meeting?.id]);

  const postSignal = async (toUserId: string, kind: string, payload: unknown) => {
    if (!meeting) return;
    await apiFetch(`/calls/${meeting.id}/signals`, token, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toUserId, kind, payload }),
    });
  };

  const loadIceConfiguration = async (roomId: string) => {
    try {
      const response = await apiFetch(`/calls/${roomId}/ice-config`, token) as { data?: { iceServers?: unknown } };
      iceServersRef.current = getSafeIceServers(response.data?.iceServers, import.meta.env.VITE_STUN_URL || "stun:stun.l.google.com:19302");
      const relayAvailable = hasTurnRelay(iceServersRef.current);
      setTurnRelayAvailable(relayAvailable);
      setIceConfigLoaded(true);
      return relayAvailable;
    } catch {
      iceServersRef.current = fallbackIceServers;
      setTurnRelayAvailable(false);
      setIceConfigLoaded(true);
      return false;
    }
  };

  const attemptIceRestart = (remoteUserId: string, peer: RTCPeerConnection) => {
    if (peerConnections.current.get(remoteUserId) !== peer || recoveringPeers.current.has(remoteUserId)) return;
    const previousAttempts = iceRestartAttempts.current.get(remoteUserId) ?? 0;
    if (!shouldAttemptIceRestart(peer.connectionState, previousAttempts)) return;
    const attempt = previousAttempts + 1;
    iceRestartAttempts.current.set(remoteUserId, attempt);
    recoveringPeers.current.add(remoteUserId);
    setConnectionStates((current) => ({ ...current, [remoteUserId]: "reconnecting" }));
    void (async () => {
      if (meeting?.id) await loadIceConfiguration(meeting.id);
      if (peerConnections.current.get(remoteUserId) !== peer) return false;
      try { peer.setConfiguration({ iceServers: iceServersRef.current }); }
      catch { setNotice("Could not refresh ICE server settings; retrying with the current connection settings."); }
      return createAndSendOffer(peer, (description) => postSignal(remoteUserId, "OFFER", description), true);
    })()
      .then((sent) => {
        if (!sent) setNotice("Trying to restore a participant connection. Check that both browsers remain online.");
      })
      .finally(() => {
        recoveringPeers.current.delete(remoteUserId);
        if (peerConnections.current.get(remoteUserId) !== peer) return;
        if (peer.connectionState === "connected") {
          clearPeerRecovery(remoteUserId);
          setConnectionStates((current) => ({ ...current, [remoteUserId]: "connected" }));
          return;
        }
        const timer = window.setTimeout(() => {
          recoveryTimers.current.delete(remoteUserId);
          if (peerConnections.current.get(remoteUserId) !== peer) return;
          if (peer.connectionState === "connected") {
            iceRestartAttempts.current.delete(remoteUserId);
            setConnectionStates((current) => ({ ...current, [remoteUserId]: "connected" }));
          } else if (attempt < MAX_ICE_RESTART_ATTEMPTS && shouldAttemptIceRestart(peer.connectionState, attempt)) {
            attemptIceRestart(remoteUserId, peer);
          } else {
            setConnectionStates((current) => ({ ...current, [remoteUserId]: "failed" }));
            setError("Could not restore a participant connection after two ICE restart attempts. Check the network or rejoin the meeting.");
          }
        }, 3000);
        recoveryTimers.current.set(remoteUserId, timer);
      });
  };

  const updateScreenSharingState = async (roomId: string, sharing: boolean) => {
    const response = await apiFetch(`/calls/${roomId}/screen-sharing`, token, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sharing }),
    }) as { data: { screenSharingUserIds: string[] } };
    setMeeting((current) => current ? { ...current, screenSharingUserIds: response.data.screenSharingUserIds } : current);
  };

  const getPeer = (remoteUserId: string, initiateFileChannel = false) => {
    const existing = peerConnections.current.get(remoteUserId);
    if (existing) return existing;
    const peer = new RTCPeerConnection({ iceServers: iceServersRef.current });
    const configureDataChannel = (channel: RTCDataChannel) => {
      channel.binaryType = "arraybuffer";
      channel.bufferedAmountLowThreshold = 256 * 1024;
      channel.onopen = () => dataChannels.current.set(remoteUserId, channel);
      channel.onclose = () => dataChannels.current.delete(remoteUserId);
      channel.onerror = () => setError("The file-sharing connection was interrupted.");
      channel.onmessage = (event) => {
        for (const id of getExpiredIncomingFileIds(incomingFiles.current.entries(), Date.now())) clearIncomingFile(id);
        if (typeof event.data === "string") {
          try {
            const message = JSON.parse(event.data) as { type?: string; id?: string; name?: string; mime?: string; size?: number };
            const metadata = validateSharedFileMetadata(message.name, message.mime, message.size);
            if (message.type === "FILE_START" && typeof message.id === "string" && /^[a-f0-9-]{36}$/iu.test(message.id) && metadata && incomingFiles.current.size < 8 && !incomingFiles.current.has(message.id) && ![...incomingFiles.current.values()].some((item) => item.from === remoteUserId)) {
              incomingFiles.current.set(message.id, { ...metadata, from: remoteUserId, chunks: [], received: 0, startedAt: Date.now() });
              incomingCleanupTimers.current.set(message.id, window.setTimeout(() => clearIncomingFile(message.id!), 120_000));
            } else if (message.type === "FILE_END" && message.id) {
              const incoming = incomingFiles.current.get(message.id);
              if (!incoming || incoming.from !== remoteUserId) return;
              clearIncomingFile(message.id);
              if (isCompleteIncomingFile(incoming, remoteUserId)) {
                const url = URL.createObjectURL(new Blob(incoming.chunks, { type: incoming.mime }));
                const nextFile = { id: message.id, name: incoming.name, url, size: incoming.size, from: meeting?.participants.find((participant) => participant.userId === incoming.from)?.name ?? "Participant" };
                const retained = retainRecentSharedFiles(sharedFilesRef.current, nextFile);
                retained.evicted.forEach((file) => URL.revokeObjectURL(file.url));
                sharedFilesRef.current = retained.files;
                setSharedFiles(retained.files);
              }
            }
          } catch { /* Ignore malformed peer transfer metadata. */ }
          return;
        }
        if (!(event.data instanceof ArrayBuffer) || event.data.byteLength < 36 || event.data.byteLength > 36 + 16 * 1024) return;
        const packet = new Uint8Array(event.data);
        const id = new TextDecoder().decode(packet.subarray(0, 36));
        const incoming = incomingFiles.current.get(id);
        if (!incoming || incoming.from !== remoteUserId) return;
        const chunk = packet.slice(36);
        incoming.received += chunk.byteLength;
        if (incoming.received > incoming.size) { clearIncomingFile(id); return; }
        incoming.chunks.push(chunk);
      };
    };
    peer.ondatachannel = (event) => configureDataChannel(event.channel);
    if (initiateFileChannel) configureDataChannel(peer.createDataChannel("vidora-file-transfer", { ordered: true }));
    const localStream = localStreamRef.current;
    const screenTrack = displayStreamRef.current?.getVideoTracks()[0];
    localStream?.getTracks().forEach((track) => {
      if (track.kind !== "video" || !screenTrack) peer.addTrack(track, localStream);
    });
    if (screenTrack && displayStreamRef.current) peer.addTrack(screenTrack, displayStreamRef.current);
    peer.onicecandidate = (event) => {
      if (event.candidate) void postSignal(remoteUserId, "ICE", event.candidate.toJSON()).catch(() => {
        setError("A call connection update could not be sent. Check your connection and rejoin if media does not connect.");
      });
    };
    peer.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      setRemoteStreams((current) => ({ ...current, [remoteUserId]: stream }));
    };
    peer.onconnectionstatechange = () => {
      if (peerConnections.current.get(remoteUserId) !== peer) return;
      if (peer.connectionState === "connected") {
        clearPeerRecovery(remoteUserId);
        setConnectionStates((current) => ({ ...current, [remoteUserId]: "connected" }));
      } else if (peer.connectionState === "failed" || peer.connectionState === "disconnected") {
        setConnectionStates((current) => ({ ...current, [remoteUserId]: "reconnecting" }));
        attemptIceRestart(remoteUserId, peer);
      } else {
        setConnectionStates((current) => ({ ...current, [remoteUserId]: peer.connectionState }));
      }
      if (peer.connectionState === "closed") {
        clearPeerRecovery(remoteUserId);
        setRemoteStreams((current) => { const next = { ...current }; delete next[remoteUserId]; return next; });
      }
    };
    peerConnections.current.set(remoteUserId, peer);
    return peer;
  };

  const startLocalMedia = async () => {
    if (typeof RTCPeerConnection === "undefined") {
      throw new Error("Video calling is not supported by this browser.");
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera and microphone access requires HTTPS or localhost and a compatible browser.");
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: cameraFacing } } });
    } catch (cause) {
      throw new Error(getMediaAccessError(cause));
    }
    localStreamRef.current = stream;
    setLocalStream(stream);
    return stream;
  };

  const startMeeting = async () => {
    setBusy(true); setError(""); setNotice("");
    try {
      await startLocalMedia();
      const response = await apiFetch("/calls", token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Vidora meeting" }) }) as { data: Meeting };
      const turnAvailable = await loadIceConfiguration(response.data.id);
      resetSignalCursor(response.data.signalCursor ?? 0);
      setMeeting(response.data); setMeetingCode(response.data.id); setMessages([]);
      if (!turnAvailable) setNotice("This call is using STUN only. Configure a TURN relay for reliable calls across restricted networks.");
      const url = new URL(window.location.href); url.searchParams.set("meeting", response.data.id); window.history.replaceState({}, "", url);
    } catch (cause) {
      stopMediaStream(localStreamRef.current);
      localStreamRef.current = null;
      setLocalStream(null);
      setError(cause instanceof Error ? cause.message : "Could not create meeting or access your camera and microphone.");
    }
    finally { setBusy(false); }
  };

  const joinMeeting = async () => {
    setBusy(true); setError(""); setNotice("");
    try {
      await startLocalMedia();
      const response = await apiFetch(`/calls/${encodeURIComponent(meetingCode.trim())}/join`, token, { method: "POST" }) as { data: Meeting };
      const turnAvailable = await loadIceConfiguration(response.data.id);
      resetSignalCursor(response.data.signalCursor ?? 0);
      setMeeting(response.data); setMessages(response.data.chat ?? []);
      if (!turnAvailable) setNotice("This call is using STUN only. Configure a TURN relay for reliable calls across restricted networks.");
      const url = new URL(window.location.href); url.searchParams.set("meeting", response.data.id); window.history.replaceState({}, "", url);
    } catch (cause) {
      stopMediaStream(localStreamRef.current);
      localStreamRef.current = null;
      setLocalStream(null);
      setError(cause instanceof Error ? cause.message : "Could not join meeting or access your camera and microphone.");
    }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (!meeting) return;
    let active = true;
    let polling = false;
    const poll = async () => {
      if (!active || polling) return;
      polling = true;
      try {
        const response = await apiFetch(`/calls/${meeting.id}/signals?after=${cursor.current}`, token) as { data: Signal[] };
        for (const signal of response.data) {
          if (seenSignals.current.has(signal.seq)) continue;
          if (signal.kind === "PARTICIPANT_JOINED") {
            const joinedId = signal.fromUserId;
            closePeerConnection(joinedId);
            setRemoteStreams((current) => { const next = { ...current }; delete next[joinedId]; return next; });
            setConnectionStates((current) => { const next = { ...current }; delete next[joinedId]; return next; });
            setSpeakingByUser((current) => { const next = { ...current }; delete next[joinedId]; return next; });
            const peer = getPeer(joinedId, true);
            const recovered = await createAndSendOffer(peer, (description) => postSignal(joinedId, "OFFER", description));
            if (!recovered) setError("A participant rejoined, but media negotiation failed. Ask them to leave and rejoin the meeting.");
          } else if (signal.kind === "OFFER") {
            const peer = getPeer(signal.fromUserId);
            await peer.setRemoteDescription(signal.payload as RTCSessionDescriptionInit);
            for (const candidate of pendingCandidates.current.get(signal.fromUserId) ?? []) await peer.addIceCandidate(candidate);
            pendingCandidates.current.delete(signal.fromUserId);
            const answer = await peer.createAnswer(); await peer.setLocalDescription(answer);
            await postSignal(signal.fromUserId, "ANSWER", peer.localDescription);
          } else if (signal.kind === "ANSWER") {
            const peer = getPeer(signal.fromUserId);
            if (peer.signalingState === "have-local-offer") {
              await peer.setRemoteDescription(signal.payload as RTCSessionDescriptionInit);
              for (const candidate of pendingCandidates.current.get(signal.fromUserId) ?? []) await peer.addIceCandidate(candidate);
              pendingCandidates.current.delete(signal.fromUserId);
            }
          } else if (signal.kind === "ICE") {
            const peer = getPeer(signal.fromUserId);
            if (peer.remoteDescription) await peer.addIceCandidate(signal.payload as RTCIceCandidateInit);
            else pendingCandidates.current.set(signal.fromUserId, [...(pendingCandidates.current.get(signal.fromUserId) ?? []), signal.payload as RTCIceCandidateInit]);
          } else if (signal.kind === "CHAT") {
            const message = signal.payload as ChatMessage;
            setMessages((current) => current.some((item) => item.id === message.id) ? current : [...current, message]);
          } else if (signal.kind === "PARTICIPANT_LEFT") {
            closePeerConnection(signal.fromUserId);
            setRemoteStreams((current) => { const next = { ...current }; delete next[signal.fromUserId]; return next; });
            setConnectionStates((current) => { const next = { ...current }; delete next[signal.fromUserId]; return next; });
            setSpeakingByUser((current) => { const next = { ...current }; delete next[signal.fromUserId]; return next; });
          } else if (signal.kind === "HOST_CHANGED") {
            const hostId = (signal.payload as { hostId?: string })?.hostId;
            if (hostId) setMeeting((current) => current ? { ...current, hostId, host: hostId === userId } : current);
          } else if (signal.kind === "SCREEN_STATE") {
            const shareState = signal.payload as { userId?: string; sharing?: boolean };
            if (shareState.userId && typeof shareState.sharing === "boolean") {
              setMeeting((current) => current ? {
                ...current,
                screenSharingUserIds: shareState.sharing
                  ? [...new Set([...(current.screenSharingUserIds ?? []), shareState.userId!])]
                  : (current.screenSharingUserIds ?? []).filter((id) => id !== shareState.userId),
              } : current);
            }
          } else if (signal.kind === "SCREEN_SHARE_STOP") {
            const screen = displayStreamRef.current;
            if (screen) await stopScreenShare(screen);
          } else if (signal.kind === "PARTICIPANT_STATE") {
            const participant = signal.payload as Participant;
            setMeeting((current) => current ? { ...current, participants: current.participants.map((item) => item.userId === participant.userId ? participant : item) } : current);
          } else if (signal.kind === "MUTE_REQUEST") {
            localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
            await apiFetch(`/calls/${meeting.id}/state`, token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ muted: true }) });
          } else if (signal.kind === "REMOVED" || signal.kind === "MEETING_ENDED") {
            const exitMessage = signal.kind === "REMOVED" ? "The host removed you from the meeting." : "The host ended this meeting.";
            void leaveLocal(false, exitMessage);
            return;
          }
          seenSignals.current.add(signal.seq);
          cursor.current = Math.max(cursor.current, signal.seq);
        }
        if (active) {
          const state = await apiFetch(`/calls/${meeting.id}/state`, token) as { data: Meeting };
          setMeeting(state.data); setMessages(state.data.chat ?? []);
        }
      } catch (cause) {
        if (active && cause instanceof Error && cause.message === "Join this meeting first.") {
          try {
            const response = await apiFetch(`/calls/${meeting.id}/join`, token, { method: "POST" }) as { data: Meeting };
            const turnAvailable = await loadIceConfiguration(response.data.id);
            resetSignalCursor(response.data.signalCursor ?? 0);
            setMeeting(response.data); setMessages(response.data.chat ?? []);
            setError("");
            setNotice(turnAvailable ? "Connection restored. Reconnecting to participants…" : "Connection restored using STUN. A TURN relay is required for some networks.");
          } catch (recoveryCause) {
            if (active) setError(recoveryCause instanceof Error ? recoveryCause.message : "Could not rejoin the meeting after the connection was interrupted.");
          }
        } else if (active && cause instanceof Error && !cause.message.includes("Meeting not found")) setError(cause.message);
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 700);
    return () => { active = false; window.clearInterval(timer); };
  }, [meeting?.id, token, userId]);

  useEffect(() => {
    if (!shouldAutoJoinMeeting(initialRoom, initialJoinAttempted.current)) return;
    initialJoinAttempted.current = true;
    setMeetingCode(initialRoom);
    void joinMeeting();
  }, []);

  useEffect(() => () => {
    displayStreamRef.current?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    displayStreamRef.current = null;
    stopMediaStream(localStreamRef.current);
    [...peerConnections.current.keys()].forEach(closePeerConnection);
    peerConnections.current.clear();
    dataChannels.current.clear();
    incomingFiles.current.clear();
    recoveringPeers.current.clear();
    recoveryTimers.current.forEach((timer) => window.clearTimeout(timer));
    recoveryTimers.current.clear();
    iceRestartAttempts.current.clear();
    sharedFilesRef.current.forEach((file) => URL.revokeObjectURL(file.url));
    incomingCleanupTimers.current.forEach((timer) => window.clearTimeout(timer));
    incomingCleanupTimers.current.clear();
    if (linkCopiedTimer.current !== null) window.clearTimeout(linkCopiedTimer.current);
    pendingCandidates.current.clear();
  }, []);

  const leaveLocal = async (notify = true, exitMessage = "") => {
    const roomId = notify ? meeting?.id : undefined;
    if (linkCopiedTimer.current !== null) { window.clearTimeout(linkCopiedTimer.current); linkCopiedTimer.current = null; }
    const displayStream = displayStreamRef.current;
    displayStreamRef.current = null;
    displayStream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    setSharing(false);
    [...peerConnections.current.keys()].forEach(closePeerConnection); peerConnections.current.clear();
    dataChannels.current.clear(); incomingFiles.current.clear();
    incomingCleanupTimers.current.forEach((timer) => window.clearTimeout(timer)); incomingCleanupTimers.current.clear();
    resetSignalCursor();
    sharedFilesRef.current.forEach((file) => URL.revokeObjectURL(file.url)); sharedFilesRef.current = []; setSharedFiles([]);
    pendingCandidates.current.clear();
    stopMediaStream(localStreamRef.current); localStreamRef.current = null;
    setLocalStream(null); setRemoteStreams({}); setSpeakingByUser({}); setLocalSpeaking(null); setMeeting(null); setMessages([]); setSeconds(0); setTurnRelayAvailable(false); setIceConfigLoaded(false); iceServersRef.current = fallbackIceServers;
    setError(exitMessage);
    if (!exitMessage) setNotice("You left the call.");
    const url = new URL(window.location.href); url.searchParams.delete("meeting"); window.history.replaceState({}, "", url);
    if (roomId) {
      void apiFetch(`/calls/${roomId}/leave`, token, { method: "POST" }).catch((cause: unknown) => {
        setError(cause instanceof Error ? `You left locally, but the room could not be updated: ${cause.message}` : "You left locally, but the room could not be updated.");
      });
    }
  };

  const shareFile = async (file?: File) => {
    if (!file || !meeting) return;
    if (sendingFile.current) { setError("Wait for the current file transfer to finish."); return; }
    const metadata = validateSharedFileMetadata(file.name, file.type, file.size);
    if (!metadata) {
      setError("Choose a supported document, image, audio, or video file under 10 MB.");
      return;
    }
    const { name, mime, size } = metadata;
    const channels = [...dataChannels.current.entries()].filter(([, channel]) => channel.readyState === "open");
    if (!channels.length) { setError("A participant must be connected before sharing a file."); return; }
    setError("");
    sendingFile.current = true;
    const id = crypto.randomUUID();
    try {
      for (const [, channel] of channels) {
        channel.send(JSON.stringify({ type: "FILE_START", id, name, mime, size }));
        for (let offset = 0; offset < size; offset += 16 * 1024) {
          while (channel.bufferedAmount > 1024 * 1024) await new Promise<void>((resolve) => {
            channel.addEventListener("bufferedamountlow", () => resolve(), { once: true });
          });
          const payload = new Uint8Array(await file.slice(offset, offset + 16 * 1024).arrayBuffer());
          const packet = new Uint8Array(36 + payload.byteLength);
          packet.set(new TextEncoder().encode(id), 0);
          packet.set(payload, 36);
          channel.send(packet.buffer);
        }
        channel.send(JSON.stringify({ type: "FILE_END", id }));
      }
    } catch { setError("The file transfer was interrupted. Reconnect and try again."); }
    finally { sendingFile.current = false; }
  };

  const toggleMedia = async (kind: "audio" | "video") => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const track = (kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks())[0];
    if (!track) { setError(kind === "audio" ? "No microphone is available in this call." : "No camera is available in this call."); return; }
    const previousEnabled = track.enabled;
    track.enabled = !previousEnabled;
    if (!meeting) return;
    try {
      const response = await apiFetch(`/calls/${meeting.id}/state`, token, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "audio" ? { muted: !track.enabled } : { cameraOff: !track.enabled }),
      }) as { data: Participant };
      setMeeting((current) => current ? { ...current, participants: current.participants.map((item) => item.userId === userId ? response.data : item) } : current);
      setError(""); setNotice(kind === "audio" ? (track.enabled ? "Microphone on." : "Microphone muted.") : (track.enabled ? "Camera on." : "Camera off."));
    } catch (cause) {
      track.enabled = previousEnabled;
      setError(cause instanceof Error ? cause.message : "Could not change the microphone or camera state.");
    }
  };

  const switchCamera = async () => {
    if (sharing || !meeting) return;
    let nextStream: MediaStream | null = null;
    let currentTrack: MediaStreamTrack | null = null;
    const replacedSenders: RTCRtpSender[] = [];
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera switching is not supported by this browser.");
      const nextFacing = cameraFacing === "user" ? "environment" : "user";
      nextStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: nextFacing } }, audio: false });
      const nextTrack = nextStream.getVideoTracks()[0];
      if (!nextTrack) throw new Error("The selected camera did not provide a video track.");
      currentTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
      nextTrack.enabled = currentTrack?.enabled ?? true;
      for (const peer of peerConnections.current.values()) {
        const sender = peer.getSenders().find((item) => item.track?.kind === "video");
        if (sender) { await sender.replaceTrack(nextTrack); replacedSenders.push(sender); }
      }
      currentTrack?.stop();
      const combined = new MediaStream([...(localStreamRef.current?.getAudioTracks() ?? []), nextTrack]);
      localStreamRef.current = combined; setLocalStream(combined); setCameraFacing(nextFacing);
      setError(""); setNotice("Camera switched.");
    } catch (cause) {
      for (const sender of replacedSenders) {
        if (currentTrack && sender.track?.kind === "video") await sender.replaceTrack(currentTrack).catch(() => undefined);
      }
      nextStream?.getTracks().forEach((track) => track.stop());
      setError(cause instanceof Error ? cause.message : "Could not switch camera.");
    }
  };

  const stopScreenShare = async (screen: MediaStream) => {
    if (displayStreamRef.current !== screen) return;
    displayStreamRef.current = null;
    screen.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    const stateUpdate = meeting ? updateScreenSharingState(meeting.id, false) : Promise.resolve();
    const camera = localStreamRef.current?.getVideoTracks()[0] ?? null;
    for (const peer of peerConnections.current.values()) {
      const sender = peer.getSenders().find((item) => item.track?.kind === "video");
      if (sender && camera && peer.signalingState !== "closed") {
        try { await sender.replaceTrack(camera); }
        catch { setError("Screen sharing stopped, but camera video could not be restored to every participant."); }
      }
    }
    if (localVideo.current && localStreamRef.current) {
      const previewStarted = await attachVideoStream(localVideo.current, localStreamRef.current);
      if (!previewStarted) setError("Camera is active, but its local preview could not restart.");
    }
    setSharing(false);
    try { await stateUpdate; }
    catch (cause) { setError(cause instanceof Error ? `Screen sharing stopped locally, but room state could not be updated: ${cause.message}` : "Screen sharing stopped locally, but room state could not be updated."); }
  };

  const shareScreen = async () => {
    if (!meeting) return;
    if (participantScreenSharingBlocked) { setError("The host has disabled participant screen sharing in this meeting."); return; }
    let screen: MediaStream | null = null;
    let screenStateRequested = false;
    const camera = localStreamRef.current?.getVideoTracks()[0] ?? null;
    const replacedSenders: RTCRtpSender[] = [];
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Screen sharing is not supported by this browser.");
      screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const track = screen.getVideoTracks()[0];
      if (!track) throw new Error("Screen sharing did not provide a video track.");
      displayStreamRef.current = screen;
      screenStateRequested = true;
      await updateScreenSharingState(meeting.id, true);
      if (displayStreamRef.current !== screen) throw new Error("The host disabled screen sharing before it could start.");
      for (const peer of peerConnections.current.values()) {
        const sender = peer.getSenders().find((item) => item.track?.kind === "video");
        if (sender) { await sender.replaceTrack(track); replacedSenders.push(sender); }
      }
      setSharing(true);
      track.onended = () => { void stopScreenShare(screen!); };
      const previewStarted = await attachVideoStream(localVideo.current, screen);
      if (!previewStarted) setError("Screen sharing started, but its local preview could not play.");
      else { setError(""); setNotice("Screen sharing started."); }
    } catch (cause) {
      for (const sender of replacedSenders) {
        if (camera && sender.track?.kind === "video") await sender.replaceTrack(camera).catch(() => undefined);
      }
      if (screen) {
        if (displayStreamRef.current === screen) displayStreamRef.current = null;
        screen.getTracks().forEach((track) => { track.onended = null; track.stop(); });
      }
      if (screenStateRequested) void updateScreenSharingState(meeting.id, false).catch(() => undefined);
      setSharing(false);
      setError(cause instanceof Error ? cause.message : "Screen sharing was not available.");
    }
  };

  const raiseHand = async () => {
    if (!meeting) return;
    const current = meeting.participants.find((item) => item.userId === userId)?.handRaised ?? false;
    try {
      const updated = await apiFetch(`/calls/${meeting.id}/state`, token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handRaised: !current }) }) as { data: Participant };
      setMeeting((value) => value ? { ...value, participants: value.participants.map((item) => item.userId === userId ? updated.data : item) } : value);
      setError(""); setNotice(updated.data.handRaised ? "Hand raised." : "Hand lowered.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update your raised hand."); }
  };

  const sendChat = async (event: FormEvent) => {
    event.preventDefault(); if (!meeting || !chatDraft.trim()) return;
    if (participantChatBlocked) { setError("The host has disabled participant chat in this meeting."); return; }
    const recipient = meeting.participants.find((participant) => participant.userId !== userId);
    if (!recipient) return setError("A participant must join before you can chat.");
    try {
      await apiFetch(`/calls/${meeting.id}/signals`, token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toUserId: recipient.userId, kind: "CHAT", payload: { text: chatDraft } }) });
      setChatDraft(""); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not send the chat message."); }
  };

  const hostAction = async (action: CallControlAction, targetUserId?: string) => {
    if (!meeting) return;
    let updatedState: Partial<Meeting> = {};
    try {
      const response = await apiFetch(`/calls/${meeting.id}/control`, token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, targetUserId }) }) as { data: Partial<Meeting> };
      updatedState = response.data;
      setMeeting((current) => current ? { ...current, ...updatedState } : current);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not apply the meeting control.");
      return;
    }
    if (action === "REMOVE" && targetUserId) {
      closePeerConnection(targetUserId);
      setRemoteStreams((current) => { const next = { ...current }; delete next[targetUserId]; return next; });
      setConnectionStates((current) => { const next = { ...current }; delete next[targetUserId]; return next; });
      setSpeakingByUser((current) => { const next = { ...current }; delete next[targetUserId]; return next; });
    }
    if (action === "END") await leaveLocal(false);
    else {
      const notices: Record<Exclude<CallControlAction, "END">, string> = {
        LOCK: "Meeting locked.", UNLOCK: "Meeting unlocked.", REMOVE: "Participant removed.",
        ASSIGN_COHOST: "Co-host assigned.", REVOKE_COHOST: "Co-host role removed.",
        RESTRICT_CHAT: "Participant chat restricted.", ALLOW_CHAT: "Participant chat re-enabled.",
        RESTRICT_SCREEN_SHARING: "Participant screen sharing restricted.", ALLOW_SCREEN_SHARING: "Participant screen sharing re-enabled.",
      };
      setError(""); setNotice(notices[action]);
    }
  };

  const copyMeetingLink = async () => {
    if (!meeting) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}?meeting=${meeting.id}`);
      setLinkCopied(true); setError(""); setNotice("Meeting link copied.");
      if (linkCopiedTimer.current !== null) window.clearTimeout(linkCopiedTimer.current);
      linkCopiedTimer.current = window.setTimeout(() => { linkCopiedTimer.current = null; setLinkCopied(false); }, 2000);
    } catch {
      setError("Clipboard access was blocked. Share the meeting code shown above instead.");
    }
  };

  const muteParticipant = async (participantId: string) => {
    try { await postSignal(participantId, "MUTE_REQUEST", {}); setError(""); setNotice("Mute request sent."); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not send the mute request."); }
  };

  const currentParticipant = meeting?.participants.find((item) => item.userId === userId);

  return <section className="subpage calls-page">
    <div className="eyebrow"><span className="live-dot" /> VIDORA WORKSPACE</div>
    <h1>Live classes and calls</h1>
    <p className="muted">Peer-to-peer WebRTC media with authenticated meeting rooms. Reliable group calls require STUN/TURN configuration.</p>
    {error && <p role="alert">{error}</p>}
    {notice && !error && <p role="status" className="call-notice">{notice}</p>}
    {!meeting ? <div className="panel">
      <button className="primary-button" disabled={busy} onClick={() => void startMeeting()}>{busy ? "Starting..." : "Start a video call"}</button>
      <label htmlFor="meeting-code">Meeting code</label><input id="meeting-code" value={meetingCode} onChange={(event) => setMeetingCode(event.target.value.toUpperCase())} maxLength={32} />
      <button disabled={busy || !meetingCode.trim()} onClick={() => void joinMeeting()}>{busy ? "Joining..." : "Join meeting"}</button>
    </div> : <>
      <h2>{meeting.title} · {meeting.id}</h2><p>Call duration: {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} · Room {meeting.locked ? "locked" : "open"}</p>
      {iceConfigLoaded && <p role="status" className="call-network-status">{turnRelayAvailable ? "TURN relay configured for this room." : "Using STUN only. Some networks require a TURN relay."}</p>}
      <button type="button" className="call-secondary-button" onClick={() => void copyMeetingLink()}>{linkCopied ? "Link copied" : "Copy meeting link"}</button>
      <div className="panel" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 12 }}>
        <article><video ref={localVideo} autoPlay muted playsInline style={{ width: "100%" }} /><p>{userName} (You){currentParticipant?.muted ? " · Muted" : " · Microphone on"}{currentParticipant?.cameraOff ? " · Camera off" : " · Camera on"}</p><p>Audio activity: {localSpeaking === null ? "unavailable" : localSpeaking ? "speaking" : "not speaking"}</p></article>
        {Object.entries(remoteStreams).map(([id, stream]) => <RemoteVideo key={id} userId={id} stream={stream} name={meeting.participants.find((item) => item.userId === id)?.name ?? "Participant"} onSpeaking={setSpeakingByUser} />)}
      </div>
      <div className="panel call-controls" aria-label="Call controls">
        <button type="button" aria-pressed={Boolean(currentParticipant?.muted)} onClick={() => void toggleMedia("audio")}>{currentParticipant?.muted ? "Turn microphone on" : "Mute microphone"}</button>
        <button type="button" aria-pressed={Boolean(currentParticipant?.cameraOff)} onClick={() => void toggleMedia("video")}>{currentParticipant?.cameraOff ? "Turn camera on" : "Turn camera off"}</button>
        <button type="button" aria-pressed={sharing} onClick={() => void shareScreen()} disabled={sharing || participantScreenSharingBlocked}>{sharing ? "Sharing screen…" : participantScreenSharingBlocked ? "Screen sharing disabled" : "Share screen"}</button>
        <button type="button" onClick={() => void switchCamera()} disabled={sharing}>Switch front / rear camera</button>
        <button type="button" aria-pressed={Boolean(currentParticipant?.handRaised)} onClick={() => void raiseHand()}>{currentParticipant?.handRaised ? "Lower hand" : "Raise hand"}</button>
        <button type="button" className="call-leave-button" onClick={() => void leaveLocal()}>Leave call</button>
        {meeting.host && <>
          <button type="button" onClick={() => void hostAction(meeting.locked ? "UNLOCK" : "LOCK")}>{meeting.locked ? "Unlock meeting" : "Lock meeting"}</button>
          <button type="button" className="call-leave-button" onClick={() => void hostAction("END")}>End meeting for all</button>
        </>}
        {isCallModerator && <>
          <button type="button" aria-pressed={Boolean(meeting.chatRestricted)} onClick={() => void hostAction(meeting.chatRestricted ? "ALLOW_CHAT" : "RESTRICT_CHAT")}>{meeting.chatRestricted ? "Re-enable participant chat" : "Restrict participant chat"}</button>
          <button type="button" aria-pressed={Boolean(meeting.screenSharingRestricted)} onClick={() => void hostAction(meeting.screenSharingRestricted ? "ALLOW_SCREEN_SHARING" : "RESTRICT_SCREEN_SHARING")}>{meeting.screenSharingRestricted ? "Re-enable participant screen sharing" : "Restrict participant screen sharing"}</button>
        </>}
      </div>
      {meeting.chatRestricted && <p role="status">Participant chat is restricted. The host and co-hosts can still send messages.</p>}
      {meeting.screenSharingRestricted && <p role="status">Participant screen sharing is restricted. The host and co-hosts can still share their screen.</p>}
      <div className="panel"><h3>Participants ({meeting.participants.length}/8)</h3>{meeting.participants.map((participant) => {
        const coHost = meeting.coHostUserIds?.includes(participant.userId) ?? false;
        const screenSharing = meeting.screenSharingUserIds?.includes(participant.userId) ?? false;
        const isLocal = participant.userId === userId;
        const participantStream = isLocal ? localStream : remoteStreams[participant.userId];
        const hasLiveMicrophone = participantStream?.getAudioTracks().some((track) => track.readyState === "live") ?? false;
        const microphone = participant.muted ? "Muted" : hasLiveMicrophone ? "On" : isLocal ? "Unavailable" : "Waiting for audio";
        const speaking = isLocal ? localSpeaking : speakingByUser[participant.userId] ?? null;
        const speakingStatus = !hasLiveMicrophone ? "No live microphone track" : speaking === null ? "Unavailable" : speaking ? "Speaking" : "Not speaking";
        const connection = isLocal ? "This device" : connectionStates[participant.userId] ?? "connecting";
        return <article className="lesson-row call-participant" key={participant.userId}>
          <div className="call-participant-info">
            <strong>{participant.name}</strong>{participant.userId === meeting.hostId ? " · Host" : coHost ? " · Co-host" : ""}{participant.handRaised ? " · Hand raised" : ""}{screenSharing ? " · Sharing screen" : ""}
            <small>Microphone: {microphone} · Camera: {participant.cameraOff ? "Off" : "On"} · Connection: {connection} · Audio: {speakingStatus}</small>
          </div>
          {participant.userId !== userId && <div className="call-participant-actions">{meeting.host && <button type="button" onClick={() => void hostAction(coHost ? "REVOKE_COHOST" : "ASSIGN_COHOST", participant.userId)}>{coHost ? "Remove co-host" : "Make co-host"}</button>}{isCallModerator && <button type="button" onClick={() => void muteParticipant(participant.userId)}>Mute request</button>}{meeting.host && <button type="button" onClick={() => void hostAction("REMOVE", participant.userId)}>Remove</button>}</div>}
        </article>;
      })}</div>
      <div className="panel"><h3>In-call chat</h3><div style={{ maxHeight: 240, overflow: "auto" }}>{messages.map((message) => <p key={message.id}><strong>{message.name}</strong>: {message.text} <small>{new Date(message.createdAt).toLocaleTimeString()}</small></p>)}</div>{participantChatBlocked && <p role="status">The host has disabled participant chat. You can still read existing messages.</p>}<form className="call-chat-form" onSubmit={(event) => void sendChat(event)}><input aria-label="Message" value={chatDraft} maxLength={1000} disabled={participantChatBlocked} onChange={(event) => setChatDraft(event.target.value)} /><button type="submit" disabled={participantChatBlocked || !chatDraft.trim()}>Send</button></form><div className="call-emoji-shortcuts" aria-label="Emoji shortcuts">{["😀", "👏", "🎉"].map((emoji) => <button type="button" key={emoji} disabled={participantChatBlocked} onClick={() => setChatDraft((value) => `${value}${emoji}`)}>{emoji}</button>)}</div><label htmlFor="call-file">Share a file (up to 10 MB)</label><input id="call-file" type="file" onChange={(event) => { void shareFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />{sharedFiles.map((file) => <p key={file.id}><a href={file.url} download={file.name}>{file.name}</a> · {(file.size / 1024).toFixed(1)} KB · from {file.from}</p>)}</div>
    </>}
  </section>;
}

function RemoteVideo({ userId, stream, name, onSpeaking }: { userId: string; stream: MediaStream; name: string; onSpeaking: Dispatch<SetStateAction<Record<string, boolean | null>>> }) {
  const element = useRef<HTMLVideoElement>(null);
  const [playBlocked, setPlayBlocked] = useState(false);
  const reportSpeaking = useCallback((speaking: boolean | null) => onSpeaking((current) => ({ ...current, [userId]: speaking })), [onSpeaking, userId]);
  useEffect(() => {
    const video = element.current;
    if (!video) return;
    video.srcObject = stream;
    void video.play().then(() => setPlayBlocked(false)).catch(() => setPlayBlocked(true));
    return () => { if (video.srcObject === stream) video.srcObject = null; };
  }, [stream]);
  useEffect(() => {
    const cleanup = createAudioActivityMonitor(stream, reportSpeaking);
    if (!cleanup) reportSpeaking(null);
    return cleanup ?? undefined;
  }, [stream, reportSpeaking]);
  const hasMicrophone = stream.getAudioTracks().some((track) => track.readyState === "live");
  return <article><video ref={element} autoPlay playsInline style={{ width: "100%" }} /><p>{name}</p>{playBlocked && <button type="button" onClick={() => { void element.current?.play().then(() => setPlayBlocked(false)).catch(() => setPlayBlocked(true)); }}>Play participant media</button>}{!hasMicrophone && <p role="status">No microphone audio track received.</p>}</article>;
}
