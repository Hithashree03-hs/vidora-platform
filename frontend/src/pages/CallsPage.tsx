import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { API_BASE_URL, apiFetch, resolveApiWebSocketUrl } from "../services/api";
import { getExpiredIncomingFileIds, isCompleteIncomingFile, retainRecentSharedFiles, validateSharedFileMetadata } from "./callFileTransfer";
import { getLocalTrackEnabled, getMediaAccessError, mergeRemoteMediaTracks, removeRemoteMediaTrack, setLocalTrackEnabled, stopMediaStream, waitForVideoTrackFrame } from "./callMedia";
import {
  acquireP2PAudioTrack,
  AudioOperationCancelledError,
  claimP2PCameraRecoveryAttempt,
  clearPeerNegotiationWork,
  countActiveSendingSendersByKind,
  createAndSendOffer,
  createCoalescingCallStateQueue,
  createInitialOfferRetryController,
  createNegotiationResetController,
  createP2PAudioPublishQueue,
  createPeerNegotiationId,
  createPeerRecoveryController,
  createSerialTaskQueue,
  findRtpSenderByKind,
  flushPendingIceCandidates,
  getCallElapsedSeconds,
  getEffectivePeerState,
  getNegotiationRecoveryFailureMessage,
  INCOMING_ANSWER_RETRY_DELAYS_MS,
  inspectPeerTransceiverByKind,
  sendIncomingAnswerWithRecovery,
  isInitialNegotiationUnstarted,
  isTrackEnded,
  createPeerOfferCoordinator,
  MAX_INITIAL_OFFER_RETRIES,
  publishP2PAudioTrack,
  rollbackPublishedAudioPeers,
  shouldAcceptIncomingOffer,
  shouldDispatchUnloadLeave,
  resetP2PCameraRecoveryAttempt,
  saveActiveMeetingSession,
  getActiveMeetingSession,
  clearActiveMeetingSession,
  dispatchUnloadBeacon,
  mapLiveKitQuality,
  parsePeerNegotiationDescription,
  sendRecoveryNoticeOverChat,
  supportsNegotiationReset,
  canUseP2PFallback,
  type CoalescingCallStateQueue,
  type OutgoingTrackPeerOutcome,
  type P2PAudioPublishQueue,
  type PeerNegotiationContext,
  type NegotiationResetSupport,
} from "./callRecovery";
import { isParticipantFeatureBlocked } from "./callPermissions";
import { createAudioActivityMonitor } from "./callSpeaking";
import { getSafeIceServers, hasTurnRelay } from "./callIceConfiguration";
import {
  applyVideoSenderBitrateLimit,
  INITIAL_VIDEO_BITRATE_STATE,
  updateAdaptiveVideoBitrateState,
  VIDEO_BITRATE_LIMITS,
  type AdaptiveVideoBitrateState,
} from "./callBandwidthAdaptation";
import {
  acquireCameraTrackWithLockRecovery,
  acquireUserMediaWithTimeout,
  buildCameraSwitchConstraints,
  CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS,
  CameraOperationCancelledError,
  CameraOperationRegistry,
  CameraSwitchError,
  canSwitchCameraFacing,
  collectPeerSenderDiagnostics,
  collectVideoOutboundStats,
  classifyCandidatePairPath,
  classifyP2PConnectionQuality,
  describeVideoTrackDiagnostics,
  enumerateCallDevices,
  findVideoRtpSender,
  inferCameraFacingMode,
  inspectPeerTransportStats,
  inspectPeerVideoTransceiver,
  isCameraHardwareBusyError,
  isCameraTrackHealthy,
  isPeerConnectionClosed,
  isTrackLive,
  isTransceiverStopped,
  isUsableCameraTrack,
  getCameraTrackVerification,
  recordCameraSwitchDiagnostic,
  replaceOutgoingVideoTrackAcrossPeers,
  sanitizeCameraDiagnosticError,
  selectCameraCandidatesForFacing,
  selectNextCameraForFacing,
  stopTrackIfLive,
  waitForCameraTrackReady,
  VideoTrackReplacementError,
  type CameraOperation,
  type CameraTrackVerification,
  type PeerTransportStatsReport,
  type AvailableDevices,
} from "./callDeviceSelection";
import { LiveKitCallSession } from "./livekitCallClient";
import {
  buildMeetingInviteUrl,
  createMeetingEncryptionKey,
  decodeBase64,
  decryptMeetingFile,
  decryptMeetingText,
  encodeBase64,
  encryptMeetingFile,
  encryptMeetingText,
  getMeetingInviteBaseUrl,
  isEncryptedMeetingFile,
  isEncryptedMeetingText,
  parseMeetingInvite,
  readMeetingEncryptionKey,
} from "./callEncryption";
import { ParticipantVideoGrid, type GridParticipant, type FloatingReaction, type ParticipantVideoState } from "./ParticipantVideoGrid";
import { PreJoinPreview, type PreJoinSettings } from "./PreJoinPreview";

type Participant = { userId: string; name: string; joinedAt: string; handRaised: boolean; muted: boolean; cameraOff: boolean };
type CallInitializationSettings = PreJoinSettings & { skipMutedMicrophoneCapture?: boolean };
type Meeting = { id: string; title: string; hostId: string; startedAt: number; maxParticipants?: number; locked?: boolean; host?: boolean; participants: Participant[]; chat?: ChatMessage[]; signalCursor?: number; coHostUserIds?: string[]; chatRestricted?: boolean; screenSharingRestricted?: boolean; screenSharingUserIds?: string[] };
type MeetingType = "ONE_TO_ONE" | "GROUP";
type CallControlAction = "LOCK" | "UNLOCK" | "REMOVE" | "END" | "ASSIGN_COHOST" | "REVOKE_COHOST" | "RESTRICT_CHAT" | "ALLOW_CHAT" | "RESTRICT_SCREEN_SHARING" | "ALLOW_SCREEN_SHARING" | "MUTE_PARTICIPANT";
type ChatMessage = { id: string; userId: string; name: string; text: string; createdAt: string };
type Signal = { seq: number; fromUserId: string; kind: string; payload: any };
type SharedFile = { id: string; name: string; url: string; size: number; from: string };
type ServerMeetingFile = { id: string; meetingId: string; fileName: string; fileSize: number; mimeType: string; uploaderId: string; uploaderName: string; createdAt: string; downloadUrl: string };
type IncomingFile = { name: string; mime: string; size: number; from: string; chunks: BlobPart[]; received: number; startedAt: number };
const fallbackIceServers = getSafeIceServers([], import.meta.env.VITE_STUN_URL || "stun:stun.l.google.com:19302");

async function revealChatMessage(message: ChatMessage, encryptionKey: string | null): Promise<ChatMessage> {
  if (!isEncryptedMeetingText(message.text)) return message;
  if (!encryptionKey) return { ...message, text: "🔒 Encrypted message — join using the complete meeting link to read it." };
  try {
    return { ...message, text: await decryptMeetingText(message.text, encryptionKey) };
  } catch {
    return { ...message, text: "🔒 Unable to decrypt this message. Check that you opened the complete meeting link." };
  }
}

async function revealChatHistory(messages: ChatMessage[], encryptionKey: string | null): Promise<ChatMessage[]> {
  return Promise.all(messages.map((message) => revealChatMessage(message, encryptionKey)));
}

export default function CallsPage({ token, userId, userName }: { token: string; userId: string; userName: string }) {
  const initialRoom = new URLSearchParams(window.location.search).get("meeting") ?? "";
  const [meetingCode, setMeetingCode] = useState(initialRoom);
  const [meetingType, setMeetingType] = useState<MeetingType>("GROUP");
  const [meetingEncryptionKey, setMeetingEncryptionKey] = useState(() => readMeetingEncryptionKey(window.location.hash));
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [callConnectionReady, setCallConnectionReady] = useState(false);
  const [prejoinState, setPrejoinState] = useState<{ active: boolean; isStarting: boolean; code: string } | null>(
    initialRoom ? { active: true, isStarting: false, code: initialRoom } : null,
  );
  const [callProvider, setCallProvider] = useState<"livekit" | "p2p">("p2p");
  const [localMicrophoneEnabled, setLocalMicrophoneEnabled] = useState(true);
  const [localCameraEnabled, setLocalCameraEnabled] = useState(true);
  const [, setLocalVideoState] = useState<ParticipantVideoState>("inactive");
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
  const [p2pTransportPaths, setP2pTransportPaths] = useState<Record<string, string>>({});
  const [livekitFallbackReason, setLivekitFallbackReason] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [p2pCameraRecoveryRequired, setP2PCameraRecoveryRequired] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<"user" | "environment">("user");
  const [connectionStates, setConnectionStates] = useState<Record<string, string>>({});
  const [sharedFiles, setSharedFiles] = useState<SharedFile[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [wsReconnectAttempt, setWsReconnectAttempt] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [layoutMode, setLayoutMode] = useState<"grid" | "presenter">("grid");
  const [floatingReactions, setFloatingReactions] = useState<FloatingReaction[]>([]);
  const [lastReactionSentAt, setLastReactionSentAt] = useState<number>(0);
  const [serverFiles, setServerFiles] = useState<ServerMeetingFile[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState<number>(0);
  const [isChatExpanded, setIsChatExpanded] = useState<boolean>(true);
  const [uploadingFile, setUploadingFile] = useState<boolean>(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);

  const handleLocalVideoStateChange = useCallback((state: ParticipantVideoState) => {
    setLocalVideoState(state);
    if (state === "waiting") setNotice("Camera enabled; waiting for video frames.");
    else if (state === "rendering") setNotice("Camera video is live.");
    else if (state === "unavailable") setNotice("Camera is enabled, but video frames are not arriving. Retry the camera preview.");
  }, []);

  // Device switching states
  const [availableDevices, setAvailableDevices] = useState<AvailableDevices>({ audioInputs: [], videoInputs: [], audioOutputs: [] });
  const [activeCameraId, setActiveCameraId] = useState<string>("");
  const [activeMicId, setActiveMicId] = useState<string>("");
  const [showDeviceSettings, setShowDeviceSettings] = useState(false);

  const socketRef = useRef<WebSocket | null>(null);
  const livekitSessionRef = useRef<LiveKitCallSession | null>(null);
  const callProviderRef = useRef<"livekit" | "p2p">("p2p");
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const meetingRef = useRef<Meeting | null>(null);
  meetingRef.current = meeting;
  const meetingEncryptionKeyRef = useRef(meetingEncryptionKey);
  meetingEncryptionKeyRef.current = meetingEncryptionKey;
  const isChatExpandedRef = useRef(isChatExpanded);
  isChatExpandedRef.current = isChatExpanded;
  const handleSignalRef = useRef<(signal: Signal, source?: "ws" | "poll") => Promise<void>>(async () => undefined);

  const isCallModerator = Boolean(meeting?.host || meeting?.coHostUserIds?.includes(userId));
  const participantChatBlocked = isParticipantFeatureBlocked(Boolean(meeting?.chatRestricted), isCallModerator);
  const participantScreenSharingBlocked = isParticipantFeatureBlocked(Boolean(meeting?.screenSharingRestricted), isCallModerator);

  const peerConnections = useRef(new Map<string, RTCPeerConnection>());
  const dataChannels = useRef(new Map<string, RTCDataChannel>());
  const incomingFiles = useRef(new Map<string, IncomingFile>());
  const incomingCleanupTimers = useRef(new Map<string, number>());
  const sendingFile = useRef(false);
  const sharedFilesRef = useRef<SharedFile[]>([]);
  sharedFilesRef.current = sharedFiles;
  const pendingCandidates = useRef(new Map<string, RTCIceCandidateInit[]>());
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamsRef = useRef(remoteStreams);
  remoteStreamsRef.current = remoteStreams;
  const displayStreamRef = useRef<MediaStream | null>(null);
  const cursor = useRef(0);
  const seenSignals = useRef(new Set<number>());
  const signalQueueRef = useRef(createSerialTaskQueue());
  const resetSignalCursor = (after = 0) => {
    cursor.current = after;
    seenSignals.current.clear();
    signalQueueRef.current.clear();
  };
  const callConnectionReadyRef = useRef(callConnectionReady);
  callConnectionReadyRef.current = callConnectionReady;
  const remoteTrackAbortControllers = useRef(new Map<string, AbortController>());
  const closeWebSocket = (ws: WebSocket | null) => {
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
    if (socketRef.current === ws) socketRef.current = null;
  };
  const missingPeerSinceRef = useRef(new Map<string, number>());
  const initialOfferRetryCountsRef = useRef(new Map<string, number>());
  const failedInitialOffersRef = useRef(new Set<string>());
  const initialOfferRetryControllerRef = useRef<ReturnType<typeof createInitialOfferRetryController> | null>(null);
  const postSignalRef = useRef<(toUserId: string, kind: string, payload: unknown, expectedRoomId?: string, forceHttp?: boolean) => Promise<void>>(async () => undefined);
  const remoteOfferInProgressRef = useRef(new WeakSet<RTCPeerConnection>());
  const incomingAnswerAbortControllersRef = useRef(new Map<string, AbortController>());
  const answeredOfferSdpRef = useRef(new WeakMap<RTCPeerConnection, string>());
  const localOfferContextsRef = useRef(new WeakMap<RTCPeerConnection, PeerNegotiationContext>());
  const remoteOfferContextsRef = useRef(new WeakMap<RTCPeerConnection, PeerNegotiationContext>());
  const peerNegotiationSupportRef = useRef(new WeakMap<RTCPeerConnection, NegotiationResetSupport>());
  const recoveryNoticeSentRef = useRef(new WeakSet<RTCPeerConnection>());
  const peerOfferCoordinatorRef = useRef<ReturnType<typeof createPeerOfferCoordinator> | null>(null);
  if (!peerOfferCoordinatorRef.current) {
    peerOfferCoordinatorRef.current = createPeerOfferCoordinator(async (peer, remoteUserId, iceRestart) => {
      const roomId = meetingRef.current?.id;
      if (!roomId) return false;
      const context = { roomId, negotiationId: createPeerNegotiationId() };
      localOfferContextsRef.current.set(peer, context);
      const sent = await createAndSendOffer(
        peer,
        (description) => postSignalRef.current(remoteUserId, "OFFER", {
          type: description.type,
          sdp: description.sdp,
          negotiationResetVersion: 1,
          ...context,
        }, roomId),
        iceRestart,
      );
      if (!sent && localOfferContextsRef.current.get(peer)?.negotiationId === context.negotiationId) {
        localOfferContextsRef.current.delete(peer);
      }
      return sent;
    }, (peer) => !remoteOfferInProgressRef.current.has(peer));
  }
  const sendPeerOffer = (peer: RTCPeerConnection, remoteUserId: string, iceRestart = false): Promise<boolean> => {
    return peerOfferCoordinatorRef.current!.send(peer, remoteUserId, iceRestart).then((sent) => {
      if (peer.signalingState === "stable" && !remoteOfferInProgressRef.current.has(peer)) {
        peerRecoveryRef.current?.handleSignalingStable(remoteUserId, peer);
      }
      return sent;
    });
  };
  const sendPeerOfferAndWait = (
    peer: RTCPeerConnection,
    remoteUserId: string,
    iceRestart = false,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    return peerOfferCoordinatorRef.current!.sendAndWait(peer, remoteUserId, iceRestart, signal).then((sent) => {
      if (peer.signalingState === "stable" && !remoteOfferInProgressRef.current.has(peer)) {
        peerRecoveryRef.current?.handleSignalingStable(remoteUserId, peer);
      }
      return sent;
    });
  };
  const loadIceConfigurationRef = useRef<(roomId: string) => Promise<boolean>>(async () => false);
  const peerRecoveryRef = useRef<ReturnType<typeof createPeerRecoveryController> | null>(null);
  if (!peerRecoveryRef.current) {
    peerRecoveryRef.current = createPeerRecoveryController({
      getPeer: (remoteUserId) => peerConnections.current.get(remoteUserId),
      refreshIceConfig: async (peer) => {
        const activeRoomId = meetingRef.current?.id;
        if (activeRoomId) await loadIceConfigurationRef.current(activeRoomId);
        if (peer.connectionState === "closed") return;
        try {
          if (typeof peer.setConfiguration === "function") {
            peer.setConfiguration({ iceServers: iceServersRef.current });
          }
        } catch {
          setNotice("Could not refresh ICE server settings; retrying with the current connection settings.");
        }
      },
      sendOffer: (remoteUserId, description) => postSignalRef.current(remoteUserId, "OFFER", description),
      isNegotiationInFlight: (peer) => peerOfferCoordinatorRef.current?.isInFlight(peer) ?? false,
      createAndSendOffer: (remoteUserId, peer, iceRestart) => sendPeerOffer(peer, remoteUserId, iceRestart),
      onConnectionStateChange: (remoteUserId, state) => {
        setConnectionStates((current) => current[remoteUserId] === state ? current : { ...current, [remoteUserId]: state });
      },
      onRemoteStreamCleared: (remoteUserId) => {
        setRemoteStreams((current) => {
          if (!(remoteUserId in current)) return current;
          const next = { ...current };
          delete next[remoteUserId];
          return next;
        });
      },
      onNotice: (message) => setNotice(message),
      onFailure: (_remoteUserId, message) => setError(
        hasTurnRelay(iceServersRef.current)
          ? message
          : `${message} Direct STUN failed without a TURN relay.`,
      ),
    });
  }
  if (!initialOfferRetryControllerRef.current) {
    initialOfferRetryControllerRef.current = createInitialOfferRetryController({
      retryCounts: initialOfferRetryCountsRef.current,
      failedPeers: failedInitialOffersRef.current,
      maxRetries: MAX_INITIAL_OFFER_RETRIES,
      getPeer: (remoteUserId) => peerConnections.current.get(remoteUserId),
      canRetry: (remoteUserId, peer) =>
        callProviderRef.current === "p2p" &&
        Boolean(meetingRef.current?.participants.some((participant) => participant.userId === remoteUserId)) &&
        peerOfferCoordinatorRef.current?.isInFlight(peer) !== true &&
        !remoteOfferInProgressRef.current.has(peer),
      sendOffer: (remoteId, peer) => sendPeerOffer(peer, remoteId),
      onFailure: (remoteId) => {
        failedInitialOffersRef.current.add(remoteId);
        missingPeerSinceRef.current.delete(remoteId);
        setConnectionStates((current) => current[remoteId] === "failed" ? current : { ...current, [remoteId]: "failed" });
        setError("Call signaling could not reach a participant after repeated attempts. Check both connections and rejoin the meeting.");
      },
    });
  }
  function discardDeferredPeerNegotiation(remoteUserId: string, peer: RTCPeerConnection) {
    remoteOfferInProgressRef.current.add(peer);
    clearPeerNegotiationWork(remoteUserId, peer, {
      pendingCandidates: pendingCandidates.current,
      offerCoordinator: peerOfferCoordinatorRef.current ?? undefined,
      initialOfferRetries: initialOfferRetryControllerRef.current ?? undefined,
      peerRecovery: peerRecoveryRef.current ?? undefined,
    });
  }
  const notifyPeerOfRecoveryFailure = (
    remoteUserId: string,
    peer: RTCPeerConnection,
    roomId: string,
    message: string,
  ) => {
    const activeMeeting = meetingRef.current;
    const encryptionKey = meetingEncryptionKeyRef.current;
    if (
      recoveryNoticeSentRef.current.has(peer) || !encryptionKey || activeMeeting?.id !== roomId ||
      peerConnections.current.get(remoteUserId) !== peer ||
      !activeMeeting.participants.some((participant) => participant.userId === remoteUserId)
    ) return;
    recoveryNoticeSentRef.current.add(peer);
    void sendRecoveryNoticeOverChat({
      text: message,
      encryptionKey,
      encrypt: encryptMeetingText,
      canSend: () => {
        const currentMeeting = meetingRef.current;
        return currentMeeting?.id === roomId &&
          peerConnections.current.get(remoteUserId) === peer &&
          Boolean(currentMeeting.participants.some((participant) => participant.userId === remoteUserId));
      },
      send: (encryptedText) => postSignalRef.current("ALL", "CHAT", { text: encryptedText }, roomId, true),
    });
  };
  const negotiationResetControllerRef = useRef<ReturnType<typeof createNegotiationResetController> | null>(null);
  if (!negotiationResetControllerRef.current) {
    negotiationResetControllerRef.current = createNegotiationResetController({
      getRoomId: () => meetingRef.current?.id,
      getPeer: (remoteUserId) => peerConnections.current.get(remoteUserId),
      getLocalOfferContext: (peer) => localOfferContextsRef.current.get(peer),
      getRemoteOfferContext: (peer) => remoteOfferContextsRef.current.get(peer),
      canRecover: (remoteUserId, peer) =>
        callProviderRef.current === "p2p" &&
        peerConnections.current.get(remoteUserId) === peer &&
        Boolean(meetingRef.current?.participants.some((participant) => participant.userId === remoteUserId)),
      sendSignal: (remoteUserId, payload) => postSignalRef.current(
        remoteUserId,
        "NEGOTIATION_RESET",
        payload,
        payload.roomId,
        true,
      ),
      onPeerReset: (remoteUserId, peer, payload) => {
        if (peerConnections.current.get(remoteUserId) !== peer) return;
        closePeerConnection(remoteUserId, payload.recoveryId);
        setRemoteStreams((current) => {
          if (!(remoteUserId in current)) return current;
          const next = { ...current };
          delete next[remoteUserId];
          return next;
        });
        setConnectionStates((current) => ({ ...current, [remoteUserId]: "reconnecting" }));
      },
      onPeerReady: (remoteUserId, roomId) => {
        const activeMeeting = meetingRef.current;
        if (
          activeMeeting?.id === roomId &&
          activeMeeting.participants.some((participant) => participant.userId === remoteUserId)
        ) reconcileRemotePeers(activeMeeting.participants);
      },
      onFailure: (remoteUserId, peer) => {
        if (peerConnections.current.get(remoteUserId) === peer) {
          // The handshake is exhausted, so discard deferred negotiation work while
          // retaining the paused peer until a late acknowledgement or explicit rejoin.
          discardDeferredPeerNegotiation(remoteUserId, peer);
        }
        setConnectionStates((current) => ({ ...current, [remoteUserId]: "failed" }));
          const message = getNegotiationRecoveryFailureMessage(peerNegotiationSupportRef.current.get(peer) ?? "unknown");
        setError(message);
        notifyPeerOfRecoveryFailure(remoteUserId, peer, meetingRef.current?.id ?? "", message);
      },
    });
  }
  const unloadDispatchedRef = useRef(false);
  const pendingMediaRecoveryRef = useRef({ camera: false, mic: false });
  const localMediaRecoveryInFlightRef = useRef({ camera: false, mic: false });
  const queuedMicRecoveryRef = useRef(false);
  const manualMicOpInFlightRef = useRef(false);
  const activeMicRecoveryOpRef = useRef<{ gen: number; controller: AbortController; roomId: string | null } | null>(null);
  const activeManualMicOpRef = useRef<{ gen: number; controller: AbortController; roomId: string | null } | null>(null);
  const activeManualMicOpModeRef = useRef<"mute" | "unmute" | "switch" | null>(null);
  const manualMicOpPhaseRef = useRef<"none" | "acquiring_or_publishing" | "syncing_state">("none");
  const deviceChangeSyncInFlightRef = useRef(false);
  const deviceChangeDirtyRef = useRef(false);
  const micOperationGenRef = useRef(0);
  const micOperationAbortRef = useRef<AbortController | null>(null);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const p2pAudioPublishQueueRef = useRef<P2PAudioPublishQueue | null>(null);
  if (!p2pAudioPublishQueueRef.current) {
    p2pAudioPublishQueueRef.current = createP2PAudioPublishQueue();
  }
  const callStateSyncQueueRef = useRef<CoalescingCallStateQueue<Participant> | null>(null);
  if (!callStateSyncQueueRef.current) {
    callStateSyncQueueRef.current = createCoalescingCallStateQueue<Participant>(
      async (targetRoomId, patch) => {
        const res = await apiFetch(`/calls/${targetRoomId}/state`, tokenRef.current, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }) as { data: Participant };
        return res.data;
      },
      (targetRoomId) => meetingRef.current?.id === targetRoomId,
    );
  }
  const authoritativeMicMutedRef = useRef<{
    muted: boolean;
    opGen: number;
    stateGen: number;
    syncState: "synced" | "in_flight" | "needs_reconcile";
    reconcileAttempts: number;
  } | null>(null);
  const localMicrophoneEnabledRef = useRef(localMicrophoneEnabled);
  localMicrophoneEnabledRef.current = localMicrophoneEnabled;
  const localCameraEnabledRef = useRef(localCameraEnabled);
  localCameraEnabledRef.current = localCameraEnabled;
  const sharingRef = useRef(sharing);
  sharingRef.current = sharing;
  const cameraFacingRef = useRef(cameraFacing);
  cameraFacingRef.current = cameraFacing;
  const activeCameraIdRef = useRef(activeCameraId);
  activeCameraIdRef.current = activeCameraId;
  const activeMicIdRef = useRef(activeMicId);
  activeMicIdRef.current = activeMicId;
  const iceServersRef = useRef<RTCIceServer[]>(fallbackIceServers);
  const linkCopiedTimer = useRef<number | null>(null);
  const leaveLocalRef = useRef<((notify?: boolean, exitMessage?: string) => Promise<void>) | null>(null);
  const stopScreenShareRef = useRef<((screen: MediaStream) => Promise<void>) | null>(null);
  const recoverInterruptedLocalMediaRef = useRef<((allowCameraDisableFallback?: boolean) => Promise<void>) | null>(null);
  const pendingP2pCameraSwitchRef = useRef(false);
  const pendingP2pDisallowDeviceIdRef = useRef<string | undefined>(undefined);
  const pendingP2pSourceFacingRef = useRef<"user" | "environment" | null>(null);
  const cameraSwitchBusyRef = useRef(false);
  const cameraOperationsRef = useRef(new CameraOperationRegistry());
  const cameraVerificationRef = useRef<CameraTrackVerification | null>(null);
  const outgoingVideoVerifyControllerRef = useRef<AbortController | null>(null);
  const peerMediaVerifyTimersRef = useRef(new Map<string, number>());
  const p2pTransportStatsBaselineRef = useRef(new WeakMap<RTCPeerConnection, PeerTransportStatsReport>());
  const p2pVideoBitrateStateRef = useRef(new WeakMap<RTCRtpSender, AdaptiveVideoBitrateState>());
  const p2pVideoBitrateUpdatesInFlightRef = useRef(new WeakSet<RTCRtpSender>());
  const p2pCameraRecoveryAttemptedRef = useRef(false);

  const abortOutgoingVideoVerification = () => {
    outgoingVideoVerifyControllerRef.current?.abort();
    outgoingVideoVerifyControllerRef.current = null;
  };

  const clearPeerMediaVerification = (remoteUserId?: string) => {
    if (remoteUserId) {
      const existing = peerMediaVerifyTimersRef.current.get(remoteUserId);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        peerMediaVerifyTimersRef.current.delete(remoteUserId);
      }
      return;
    }
    peerMediaVerifyTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    peerMediaVerifyTimersRef.current.clear();
  };

  const schedulePeerMediaVerification = (remoteUserId: string, peer: RTCPeerConnection, delayMs: number, allowRecovery = true) => {
    clearPeerMediaVerification(remoteUserId);
    const timer = window.setTimeout(async () => {
      peerMediaVerifyTimersRef.current.delete(remoteUserId);
      if (
        !meetingRef.current ||
        callProviderRef.current !== "p2p" ||
        peerConnections.current.get(remoteUserId) !== peer ||
        peer.connectionState === "closed" ||
        peer.signalingState === "closed"
      ) {
        return;
      }
      const report = await inspectPeerTransportStats(peer);
      if (!report || peerConnections.current.get(remoteUserId) !== peer || report.connectionState === "closed" || report.signalingState === "closed") {
        return;
      }
      const previousReport = p2pTransportStatsBaselineRef.current.get(peer);
      const p2pQuality = classifyP2PConnectionQuality(report, previousReport);
      p2pTransportStatsBaselineRef.current.set(peer, report);
      const recoveryActive = Boolean(peerRecoveryRef.current?.isRecovering(remoteUserId));
      if (p2pQuality !== "unknown" && !(p2pQuality === "lost" && recoveryActive)) {
        setConnectionStates((current) => {
          if (p2pQuality === "lost" && (current[remoteUserId] === "failed" || current[remoteUserId] === "reconnecting")) {
            return current;
          }
          return current[remoteUserId] === p2pQuality ? current : { ...current, [remoteUserId]: p2pQuality };
        });
      }
      const videoSender = findVideoRtpSender(peer);
      if (videoSender?.track?.readyState === "live" && p2pQuality !== "unknown" && p2pQuality !== "lost") {
        const currentBitrateState = p2pVideoBitrateStateRef.current.get(videoSender) ?? INITIAL_VIDEO_BITRATE_STATE;
        const nextBitrateState = updateAdaptiveVideoBitrateState(currentBitrateState, p2pQuality);
        const isInitialized = p2pVideoBitrateStateRef.current.has(videoSender);
        const profileChanged = !isInitialized || nextBitrateState.profile !== currentBitrateState.profile;
        if (profileChanged && !p2pVideoBitrateUpdatesInFlightRef.current.has(videoSender)) {
          p2pVideoBitrateUpdatesInFlightRef.current.add(videoSender);
          void applyVideoSenderBitrateLimit(videoSender, VIDEO_BITRATE_LIMITS[nextBitrateState.profile])
            .then((applied) => {
              if (applied && peerConnections.current.get(remoteUserId) === peer && findVideoRtpSender(peer) === videoSender) {
                p2pVideoBitrateStateRef.current.set(videoSender, nextBitrateState);
              }
            })
            .finally(() => p2pVideoBitrateUpdatesInFlightRef.current.delete(videoSender));
        } else if (isInitialized && !profileChanged) {
          p2pVideoBitrateStateRef.current.set(videoSender, nextBitrateState);
        }
      }
      const candidatePair = report.selectedCandidatePair;
      const candidatePath = classifyCandidatePairPath(candidatePair?.localCandidateType, candidatePair?.remoteCandidateType);
      if (candidatePath !== "unknown") {
        const label = candidatePath === "relay"
          ? "Media relay: TURN relay active"
          : candidatePath === "server-reflexive"
            ? "Media path: STUN server-reflexive"
            : candidatePath === "peer-reflexive"
              ? "Media path: peer-reflexive ICE"
              : "Media path: direct host peer";
        setP2pTransportPaths((current) => current[remoteUserId] === label
          ? current
          : { ...current, [remoteUserId]: label });
      } else {
        setP2pTransportPaths((current) => {
          if (!(remoteUserId in current)) return current;
          const next = { ...current };
          delete next[remoteUserId];
          return next;
        });
      }
      recordCameraSwitchDiagnostic({
        mode: "p2p",
        stage: "peer-transport-check",
        outcome:
          report.iceConnectionState === "failed" || report.connectionState === "failed"
            ? "warn"
            : "info",
        details: {
          hasRemoteStream: Boolean(remoteStreamsRef.current?.[remoteUserId]),
          turnRelayAvailable: hasTurnRelay(iceServersRef.current),
          report,
        },
      });
      const isIceConnected =
        report.connectionState === "connected" ||
        report.iceConnectionState === "connected" ||
        report.iceConnectionState === "completed";
      if (!isIceConnected) {
        if (!hasTurnRelay(iceServersRef.current) && (report.iceConnectionState === "failed" || report.connectionState === "failed")) {
          setNotice((prev) => prev || "Direct P2P connection failed using STUN only. A TURN relay may be required across mobile or restricted networks.");
        }
        return;
      }
      schedulePeerMediaVerification(remoteUserId, peer, 8_000, false);
      const expectsAudio = Boolean(
        localMicrophoneEnabledRef.current && localStreamRef.current?.getAudioTracks().some((t) => t.readyState === "live"),
      );
      const expectsVideo = Boolean(
        (localCameraEnabledRef.current && localStreamRef.current?.getVideoTracks().some((t) => t.readyState === "live")) ||
        (sharingRef.current && displayStreamRef.current?.getVideoTracks().some((t) => t.readyState === "live")),
      );
      if (allowRecovery && peer.signalingState === "stable" && (expectsAudio || expectsVideo)) {
        const videoInspection = inspectPeerVideoTransceiver(peer);
        const missingOrBlockedVideo = expectsVideo && report.outboundVideo.bytes === 0 && (
          !videoInspection.sender ||
          !videoInspection.sender.track ||
          videoInspection.needsDirectionUpgrade ||
          videoInspection.isUnnegotiated
        );
        const audioInspection = inspectPeerTransceiverByKind(peer, "audio");
        const missingAudio = expectsAudio && report.outboundAudio.bytes === 0 && (
          !audioInspection.sender ||
          !audioInspection.sender.track ||
          audioInspection.needsDirectionUpgrade ||
          audioInspection.isUnnegotiated
        );
        if (missingOrBlockedVideo || missingAudio) {
          await sendPeerOffer(peer, remoteUserId);
        }
      }
    }, Math.max(250, delayMs));
    peerMediaVerifyTimersRef.current.set(remoteUserId, timer);
  };

  const beginCameraOperation = (roomId: string): CameraOperation | null => {
    const operation = cameraOperationsRef.current.begin(roomId);
    if (operation) cameraSwitchBusyRef.current = true;
    return operation;
  };
  const isCameraOperationCurrent = (operation: CameraOperation) => cameraOperationsRef.current.isCurrent(operation);
  const finishCameraOperation = (operation: CameraOperation) => {
    if (cameraOperationsRef.current.finish(operation)) cameraSwitchBusyRef.current = false;
  };

  const syncSelectedCameraState = (
    track: MediaStreamTrack | null,
    fallbackFacing?: "user" | "environment",
    fallbackDeviceId?: string,
  ) => {
    let settings: MediaTrackSettings = {};
    try {
      settings = track?.getSettings?.() ?? {};
    } catch {
      settings = {};
    }
    const deviceId = typeof settings.deviceId === "string" && settings.deviceId ? settings.deviceId : fallbackDeviceId;
    if (deviceId) setActiveCameraId(deviceId);

    const detectedFacing = settings.facingMode === "user" || settings.facingMode === "environment"
      ? settings.facingMode
      : inferCameraFacingMode(track?.label) ?? fallbackFacing;
    if (detectedFacing) setCameraFacing(detectedFacing);
  };

  const refreshLiveKitLocalStream = (
    cameraMustBeAvailable = false,
    fallbackFacing?: "user" | "environment",
  ) => {
    const stream = livekitSessionRef.current?.getLocalMediaStream() ?? null;
    const existingTracks = localStreamRef.current?.getTracks() ?? [];
    const nextTracks = stream?.getTracks() ?? [];
    const tracksUnchanged =
      Boolean(localStreamRef.current) === Boolean(stream) &&
      existingTracks.length === nextTracks.length &&
      existingTracks.every((track, index) => track === nextTracks[index]);
    if (!tracksUnchanged) {
      localStreamRef.current = stream;
      setLocalStream(stream);
    }
    const activeVideo = livekitSessionRef.current?.getActiveVideoTrack() ?? null;
    if (activeVideo) {
      syncSelectedCameraState(
        activeVideo,
        fallbackFacing,
        livekitSessionRef.current?.getPreferredVideoDeviceId(),
      );
    } else if (cameraMustBeAvailable) {
      setLocalCameraEnabled(false);
    }
  };

  const clearIncomingFile = (id: string) => {
    incomingFiles.current.delete(id);
    const timer = incomingCleanupTimers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    incomingCleanupTimers.current.delete(id);
  };

  const closePeerConnection = (remoteUserId: string, preserveRecoveryId?: string) => {
    clearPeerMediaVerification(remoteUserId);
    incomingAnswerAbortControllersRef.current.get(remoteUserId)?.abort();
    incomingAnswerAbortControllersRef.current.delete(remoteUserId);
    missingPeerSinceRef.current.delete(remoteUserId);
    remoteTrackAbortControllers.current.get(remoteUserId)?.abort();
    remoteTrackAbortControllers.current.delete(remoteUserId);
    const channel = dataChannels.current.get(remoteUserId);
    if (channel) {
      channel.onopen = null;
      channel.onclose = null;
      channel.onerror = null;
      channel.onmessage = null;
      if (channel.readyState !== "closed") channel.close();
    }
    const peer = peerConnections.current.get(remoteUserId);
    if (peer) peerOfferCoordinatorRef.current?.clearPeer(peer);
    clearPeerNegotiationWork(remoteUserId, peer, {
      pendingCandidates: pendingCandidates.current,
      initialOfferRetries: initialOfferRetryControllerRef.current ?? undefined,
      peerRecovery: peerRecoveryRef.current ?? undefined,
      negotiationReset: negotiationResetControllerRef.current ?? undefined,
    }, preserveRecoveryId);
    initialOfferRetryCountsRef.current.delete(remoteUserId);
    failedInitialOffersRef.current.delete(remoteUserId);
    if (peer) {
      remoteOfferInProgressRef.current.delete(peer);
      answeredOfferSdpRef.current.delete(peer);
      localOfferContextsRef.current.delete(peer);
      remoteOfferContextsRef.current.delete(peer);
        peerNegotiationSupportRef.current.delete(peer);
        recoveryNoticeSentRef.current.delete(peer);
      peer.onicecandidate = null;
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      peer.oniceconnectionstatechange = null;
      peer.onsignalingstatechange = null;
      peer.onicegatheringstatechange = null;
      peer.onnegotiationneeded = null;
      peer.ondatachannel = null;
      peer.onicecandidateerror = null;
      if (peer.connectionState !== "closed") peer.close();
    }
    peerConnections.current.delete(remoteUserId);
    dataChannels.current.delete(remoteUserId);
    setP2pTransportPaths((current) => {
      if (!(remoteUserId in current)) return current;
      const next = { ...current };
      delete next[remoteUserId];
      return next;
    });
  };

  // Enumerate in-call devices (subsequent devicechange refreshes are serialized in the media lifecycle effect)
  useEffect(() => {
    if (!meeting) return;
    void enumerateCallDevices().then(setAvailableDevices);
  }, [meeting?.id]);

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

  useEffect(() => {
    if (!meeting || callProvider !== "p2p") return;
    const cleanups: Array<() => void> = [];
    for (const [remoteUserId, stream] of Object.entries(remoteStreams)) {
      const cleanup = createAudioActivityMonitor(stream, (speaking) => {
        setSpeakingByUser((current) => current[remoteUserId] === speaking ? current : { ...current, [remoteUserId]: speaking });
      });
      if (cleanup) cleanups.push(cleanup);
    }
    return () => {
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [remoteStreams, meeting?.id, callProvider]);

  const postSignal = async (toUserId: string, kind: string, payload: unknown, expectedRoomId?: string, forceHttp = false) => {
    const activeMeeting = meetingRef.current;
    if (!activeMeeting || (expectedRoomId && activeMeeting.id !== expectedRoomId)) {
      if (expectedRoomId) throw new Error("The meeting changed before signaling recovery completed.");
      return;
    }
    const ws = socketRef.current;
    if (!forceHttp && ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: "SIGNAL", toUserId, kind, payload }));
        return;
      } catch {
        // Fallback to HTTP
      }
    }
    await apiFetch(`/calls/${activeMeeting.id}/signals`, token, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toUserId, kind, payload }),
    });
  };
  postSignalRef.current = postSignal;

  const loadIceConfiguration = async (roomId: string) => {
    try {
      const response = await apiFetch(`/calls/${roomId}/ice-config`, token) as { data?: { iceServers?: unknown } };
      iceServersRef.current = getSafeIceServers(response.data?.iceServers, import.meta.env.VITE_STUN_URL || "stun:stun.l.google.com:19302");
      for (const peer of peerConnections.current.values()) {
        if (peer.connectionState === "closed" || peer.signalingState === "closed") continue;
        try {
          if (typeof peer.setConfiguration === "function") {
            peer.setConfiguration({ iceServers: iceServersRef.current });
          }
        } catch {
          // Ignore browsers that reject mid-flight setConfiguration updates.
        }
      }
      const relayAvailable = hasTurnRelay(iceServersRef.current);
      setTurnRelayAvailable(relayAvailable);
      setIceConfigLoaded(true);
      return relayAvailable;
    } catch {
      iceServersRef.current = fallbackIceServers;
      setTurnRelayAvailable(false);
      setIceConfigLoaded(true);
      setP2pTransportPaths({});
      return false;
    }
  };
  loadIceConfigurationRef.current = loadIceConfiguration;

  const attemptIceRestart = (remoteUserId: string, peer: RTCPeerConnection, options?: { resetAttempts?: boolean }) => {
    peerRecoveryRef.current?.attemptIceRestart(remoteUserId, peer, options);
  };

  const syncPeerConnectionState = (remoteUserId: string, peer: RTCPeerConnection) => {
    peerRecoveryRef.current?.syncPeerState(remoteUserId, peer);
    if (
      peer.connectionState === "connected" ||
      peer.iceConnectionState === "connected" ||
      peer.iceConnectionState === "completed"
    ) {
      initialOfferRetryControllerRef.current?.clearPeer(remoteUserId);
      schedulePeerMediaVerification(remoteUserId, peer, 1_500);
    } else if (
      peer.connectionState === "failed" ||
      peer.iceConnectionState === "failed" ||
      peer.connectionState === "closed"
    ) {
      clearPeerMediaVerification(remoteUserId);
    }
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
        } else if (event.data instanceof ArrayBuffer && event.data.byteLength > 36) {
          const id = new TextDecoder().decode(event.data.slice(0, 36));
          const chunk = event.data.slice(36);
          const incoming = incomingFiles.current.get(id);
          if (!incoming || incoming.from !== remoteUserId) return;
          incoming.received += chunk.byteLength;
          if (incoming.received > incoming.size) { clearIncomingFile(id); return; }
          incoming.chunks.push(chunk);
        }
      };
    };
    peer.ondatachannel = (event) => configureDataChannel(event.channel);
    if (initiateFileChannel) configureDataChannel(peer.createDataChannel("vidora-file-transfer", { ordered: true }));
    const localStream = localStreamRef.current;
    const screenTrack = displayStreamRef.current?.getVideoTracks().find((track) => track.readyState !== "ended");
    const liveAudioTracks = localStream?.getAudioTracks().filter((track) => track.readyState !== "ended") ?? [];
    const liveVideoTracks = localStream?.getVideoTracks().filter((track) => track.readyState !== "ended") ?? [];
    liveAudioTracks.forEach((track) => {
      if (localStream) peer.addTrack(track, localStream);
    });
    if (!screenTrack) {
      liveVideoTracks.forEach((track) => {
        if (localStream) peer.addTrack(track, localStream);
      });
    } else if (displayStreamRef.current) {
      peer.addTrack(screenTrack, displayStreamRef.current);
    }
    if (initiateFileChannel && typeof peer.addTransceiver === "function") {
      if (!liveAudioTracks.length && !peer.getSenders().some((sender) => sender.track?.kind === "audio")) {
        peer.addTransceiver("audio", { direction: "sendrecv" });
      }
      if (!screenTrack && !liveVideoTracks.length && !peer.getSenders().some((sender) => sender.track?.kind === "video")) {
        peer.addTransceiver("video", { direction: "sendrecv" });
      }
    }
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        const candidateType = event.candidate.type ?? null;
        if (candidateType) {
          recordCameraSwitchDiagnostic({
            mode: "p2p",
            stage: "ice-candidate-gathered",
            outcome: "info",
            details: {
              candidateType,
              protocol: event.candidate.protocol ?? null,
              turnRelayAvailable: hasTurnRelay(iceServersRef.current),
            },
          });
        }
        void postSignal(remoteUserId, "ICE", event.candidate.toJSON()).catch(() => {
          setError("A call connection update could not be sent. Check your connection and rejoin if media does not connect.");
        });
      }
    };
    peer.onicegatheringstatechange = () => {
      if (peerConnections.current.get(remoteUserId) !== peer) return;
      recordCameraSwitchDiagnostic({
        mode: "p2p",
        stage: "ice-gathering-state",
        outcome: "info",
        details: {
          iceGatheringState: peer.iceGatheringState,
          iceConnectionState: peer.iceConnectionState,
          connectionState: peer.connectionState,
        },
      });
    };
    peer.onicecandidateerror = (event) => {
      if (peerConnections.current.get(remoteUserId) !== peer) return;
      const errorCode = "errorCode" in event ? Number(event.errorCode) : 0;
      if (errorCode === 701) return;
      recordCameraSwitchDiagnostic({
        mode: "p2p",
        stage: "ice-candidate-error",
        outcome: "warn",
        details: {
          errorCode,
          errorText: "errorText" in event ? String(event.errorText ?? "") : "",
          url: "url" in event ? String(event.url ?? "") : "",
        },
      });
    };
    const trackController = new AbortController();
    remoteTrackAbortControllers.current.get(remoteUserId)?.abort();
    remoteTrackAbortControllers.current.set(remoteUserId, trackController);
    peer.ontrack = (event) => {
      if (peerConnections.current.get(remoteUserId) !== peer) return;
      setRemoteStreams((current) => {
        const stream = mergeRemoteMediaTracks(current[remoteUserId] ?? null, event.streams, event.track);
        return stream ? { ...current, [remoteUserId]: stream } : current;
      });
      event.track.addEventListener("ended", () => {
        if (peerConnections.current.get(remoteUserId) !== peer) return;
        setRemoteStreams((current) => {
          const stream = removeRemoteMediaTrack(current[remoteUserId] ?? null, event.track);
          if (!stream) {
            const next = { ...current };
            delete next[remoteUserId];
            return next;
          }
          return { ...current, [remoteUserId]: stream };
        });
      }, { once: true, signal: trackController.signal });
    };
    peer.onconnectionstatechange = () => syncPeerConnectionState(remoteUserId, peer);
    peer.oniceconnectionstatechange = () => syncPeerConnectionState(remoteUserId, peer);
    peer.onsignalingstatechange = () => {
      if (peerConnections.current.get(remoteUserId) !== peer) return;
      if (peer.signalingState === "stable") {
        void flushPendingIceCandidates(peer, pendingCandidates.current, remoteUserId);
        if (!remoteOfferInProgressRef.current.has(peer)) {
          peerOfferCoordinatorRef.current?.flush(peer);
          peerRecoveryRef.current?.handleSignalingStable(remoteUserId, peer);
        }
      }
    };
    peerConnections.current.set(remoteUserId, peer);
    setConnectionStates((current) => current[remoteUserId] ? current : { ...current, [remoteUserId]: "connecting" });
    schedulePeerMediaVerification(remoteUserId, peer, 4_500, false);
    return peer;
  };

  const startLocalMedia = async (settings?: CallInitializationSettings) => {
    if (typeof RTCPeerConnection === "undefined") {
      throw new Error("Video calling is not supported by this browser.");
    }
    const canSkipCapture = Boolean(
      settings?.skipMutedMicrophoneCapture &&
      settings.microphoneEnabled === false &&
      settings.cameraEnabled === false,
    );
    if (!navigator.mediaDevices?.getUserMedia && !canSkipCapture) {
      throw new Error("Camera and microphone access requires HTTPS or localhost and a compatible browser.");
    }
    const defaultAudioConstraint: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const audioConstraint = settings?.audioDeviceId
      ? { deviceId: { exact: settings.audioDeviceId } }
      : defaultAudioConstraint;
    const videoConstraint: MediaTrackConstraints = settings?.videoDeviceId
      ? { deviceId: { exact: settings.videoDeviceId } }
      : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: cameraFacing } };

    let stream: MediaStream;
    let cameraUnavailable = settings?.cameraEnabled === false;
    const acquireWithBusyRetry = async (constraints: MediaStreamConstraints): Promise<MediaStream> => {
      let lastError: unknown;
      for (let attempt = 0; attempt <= CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS.length; attempt += 1) {
        try {
          return await acquireUserMediaWithTimeout(constraints, undefined, 15_000);
        } catch (cause) {
          lastError = cause;
          const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
          const message = cause instanceof Error ? cause.message.toLowerCase() : "";
          const isTimeout = name === "AbortError" && message.includes("timed out");
          const transient = !isTimeout && (isCameraHardwareBusyError(cause) || name === "NotReadableError" || name === "AbortError" || name === "TrackStartError");
          if (!transient || attempt >= CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS.length) {
            throw cause;
          }
          await new Promise((resolve) => window.setTimeout(resolve, CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[attempt]));
        }
      }
      throw lastError;
    };

    const tryAcquirePreferredBoth = async (): Promise<MediaStream> => {
      try {
        return await acquireWithBusyRetry({ audio: audioConstraint, video: videoConstraint });
      } catch (primaryErr) {
        const name = primaryErr && typeof primaryErr === "object" && "name" in primaryErr ? String(primaryErr.name) : "";
        if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError" || name === "NotFoundError" || name === "DevicesNotFoundError") {
          try {
            return await acquireWithBusyRetry({ audio: defaultAudioConstraint, video: { facingMode: { ideal: cameraFacing } } });
          } catch {
            return await acquireWithBusyRetry({ audio: defaultAudioConstraint, video: true });
          }
        }
        throw primaryErr;
      }
    };

    if (settings?.skipMutedMicrophoneCapture && settings.microphoneEnabled === false) {
      if (settings.cameraEnabled === false) {
        stream = new MediaStream();
        cameraUnavailable = true;
      } else {
        try {
          stream = await acquireWithBusyRetry({ audio: false, video: videoConstraint });
        } catch {
          try {
            stream = await acquireWithBusyRetry({ audio: false, video: true });
          } catch (cause) {
            stream = new MediaStream();
            cameraUnavailable = true;
            setNotice(`${getMediaAccessError(cause)} Continuing without active media. You can turn devices on when permissions allow.`);
          }
        }
      }
    } else if (settings?.cameraEnabled === false) {
      try {
        stream = await acquireWithBusyRetry({ audio: audioConstraint, video: false });
      } catch {
        try {
          stream = settings?.audioDeviceId
            ? await acquireWithBusyRetry({ audio: defaultAudioConstraint, video: false })
            : new MediaStream();
          if (!stream.getAudioTracks().length) {
            setNotice("Microphone was not accessible; joined without active microphone. You can turn it on once permissions allow.");
          }
        } catch {
          stream = new MediaStream();
          setNotice("Microphone was not accessible; joined without active microphone. You can turn it on once permissions allow.");
        }
      }
    } else {
      try {
        stream = await tryAcquirePreferredBoth();
      } catch {
        try {
          stream = await acquireWithBusyRetry({ audio: audioConstraint, video: false });
          cameraUnavailable = true;
          setNotice("Camera was not available or permission was denied; continuing with microphone only.");
        } catch {
          try {
            stream = await acquireWithBusyRetry({ audio: false, video: videoConstraint });
            setNotice("Microphone was not available or permission was denied; continuing with camera only.");
          } catch (cause) {
            stream = new MediaStream();
            cameraUnavailable = true;
            setNotice(`${getMediaAccessError(cause)} Continuing with camera and microphone off — grant permissions or connect a device to turn them on.`);
          }
        }
      }
    }

    if (settings?.microphoneEnabled === false) {
      stream.getAudioTracks().forEach((track) => { track.enabled = false; });
    }
    if (settings?.cameraEnabled === false) {
      stream.getVideoTracks().forEach((track) => { track.enabled = false; });
    }
    localStreamRef.current = stream;
    let initialVideoTrack: MediaStreamTrack | null = stream.getVideoTracks()[0] ?? null;
    if (settings?.cameraEnabled !== false && initialVideoTrack) {
      const cameraReady = await waitForCameraTrackReady(initialVideoTrack);
      if (cameraReady) {
        void waitForVideoTrackFrame(initialVideoTrack, { timeoutMs: 1_500 }).catch(() => false);
      }
      if (!cameraReady) {
        if (initialVideoTrack && initialVideoTrack.readyState !== "ended") initialVideoTrack.stop();
        if (initialVideoTrack) stream.removeTrack(initialVideoTrack);
        initialVideoTrack = null;
        setLocalCameraEnabled(false);
        pendingP2pCameraSwitchRef.current = true;
        setError("Camera access succeeded, but the camera did not produce video frames. Continue without video or turn the camera on again to retry.");
      } else {
        setLocalCameraEnabled(true);
      }
    } else {
      setLocalCameraEnabled(false);
    }
    setLocalStream(stream);
    syncSelectedCameraState(initialVideoTrack, cameraFacing, settings?.videoDeviceId);
    const initialAudioDeviceId = stream.getAudioTracks()[0]?.getSettings?.().deviceId ?? settings?.audioDeviceId;
    if (initialAudioDeviceId) {
      setActiveMicId(initialAudioDeviceId);
      activeMicIdRef.current = initialAudioDeviceId;
    }
    updateLocalMicrophoneEnabledState(getLocalTrackEnabled(stream, "audio") === true);
    pendingP2pCameraSwitchRef.current = cameraUnavailable || !initialVideoTrack;
    pendingP2pDisallowDeviceIdRef.current = undefined;
    pendingP2pSourceFacingRef.current = null;
    await enumerateCallDevices().then(setAvailableDevices).catch(() => undefined);
    return stream;
  };

  const syncLocalDeviceState = async (roomId: string, microphoneEnabled: boolean, cameraEnabled: boolean) => {
    updateLocalMicrophoneEnabledState(microphoneEnabled);
    setLocalCameraEnabled(cameraEnabled);
    const patch = { muted: !microphoneEnabled, cameraOff: !cameraEnabled };
    const syncGen = micOperationGenRef.current;
    const expectedStateGen = (callStateSyncQueueRef.current?.getLatestGen() ?? 0) + 1;
    authoritativeMicMutedRef.current = {
      muted: patch.muted,
      opGen: syncGen,
      stateGen: expectedStateGen,
      syncState: "in_flight",
      reconcileAttempts: 0,
    };
    setMeeting((current) => current ? {
      ...current,
      participants: current.participants.map((item) => item.userId === userId ? { ...item, ...patch } : item),
    } : current);
    await callStateSyncQueueRef.current!.enqueue({
      roomId,
      patch,
      opGen: syncGen,
      onSuccess: (participant, meta) => {
        if (!meta.isLatest || micOperationGenRef.current !== syncGen || meetingRef.current?.id !== roomId) return;
        const serverMutedMismatch = typeof participant?.muted === "boolean" && participant.muted !== patch.muted;
        authoritativeMicMutedRef.current = {
          muted: patch.muted,
          opGen: syncGen,
          stateGen: meta.stateGen,
          syncState: serverMutedMismatch ? "needs_reconcile" : "synced",
          reconcileAttempts: 0,
        };
        const mergedParticipant = mergeAuthoritativeParticipantMuted(participant);
        setMeeting((current) => current ? {
          ...current,
          participants: current.participants.map((item) => item.userId === userId ? mergedParticipant : item),
        } : current);
      },
      onError: (_cause, meta) => {
        if (!meta.isLatest || micOperationGenRef.current !== syncGen || meetingRef.current?.id !== roomId) return;
        authoritativeMicMutedRef.current = {
          muted: patch.muted,
          opGen: syncGen,
          stateGen: meta.stateGen,
          syncState: "needs_reconcile",
          reconcileAttempts: 0,
        };
        setError("Your device settings are active locally, but participant status could not be synchronized.");
      },
    });
  };

  const initializeCallConnection = async (roomId: string, settings?: CallInitializationSettings, encryptionKey = meetingEncryptionKeyRef.current) => {
    resetP2PCameraRecoveryAttempt(p2pCameraRecoveryAttemptedRef);
    unloadDispatchedRef.current = false;
    cancelMicOperations();
    callStateSyncQueueRef.current?.reset();
    authoritativeMicMutedRef.current = null;
    pendingMediaRecoveryRef.current = { camera: false, mic: false };
    missingPeerSinceRef.current.clear();
    // 1. Fetch meeting access token from backend
    const tokenResponse = await apiFetch(`/calls/${roomId}/token`, token) as {
      data: {
        token: string;
        provider: "livekit" | "webrtc-signaling";
        fallbackReason?: string;
        serverUrl: string;
        roomCode: string;
        role: string;
      };
    };

    // 2. If LiveKit SFU provider is returned, connect via LiveKit SFU Client
    if (tokenResponse.data.provider === "livekit" && tokenResponse.data.serverUrl) {
      // Prevent concurrently arriving signaling events from starting a P2P
      // peer while the LiveKit connection is still being established.
      callProviderRef.current = "livekit";
      setLivekitFallbackReason(null);
      let session: LiveKitCallSession | null = null;
      try {
        session = new LiveKitCallSession({
          onStreamsChanged: (streams) => setRemoteStreams({ ...streams }),
          onActiveSpeakersChanged: (speakerIds) => {
            const activeSpeakers = new Set(speakerIds);
            setSpeakingByUser((current) => {
              const participantIds = new Set([...Object.keys(current), ...speakerIds]);
              return Object.fromEntries([...participantIds].map((id) => [id, activeSpeakers.has(id)]));
            });
            setLocalSpeaking(activeSpeakers.has(userId));
          },
          onTrackMuteChanged: (participantId, kind, muted) => {
            setMeeting((current) => current ? {
              ...current,
              participants: current.participants.map((participant) => participant.userId === participantId
                ? { ...participant, ...(kind === "audio" ? { muted } : { cameraOff: muted }) }
                : participant),
            } : current);
          },
          onLocalCameraStateChanged: (enabled) => {
            if (cameraSwitchBusyRef.current) return;
            setLocalCameraEnabled(enabled);
            refreshLiveKitLocalStream();
          },
          onScreenShareChanged: (isSharing) => {
            setSharing(isSharing);
            refreshLiveKitLocalStream();
            if (!livekitSessionRef.current) return;
            void updateScreenSharingState(roomId, isSharing).catch(async (cause) => {
              if (isSharing) {
                await livekitSessionRef.current?.setScreenShareEnabled(false);
                refreshLiveKitLocalStream();
                setSharing(false);
              }
              setError(cause instanceof Error ? `Screen sharing state could not be synchronized: ${cause.message}` : "Screen sharing state could not be synchronized.");
            });
          },
          onConnectionStateChanged: (state) => {
            if (state === "connected") setNotice(encryptionKey
              ? "LiveKit SFU E2EE media, WSS/HTTPS signaling, and encrypted chat/files are active. Keep the full invite link private."
              : "LiveKit SFU media is encrypted in transit (DTLS-SRTP/WSS). Join with the full invite link to enable E2EE.");
            else if (state === "reconnecting") setNotice("Network interrupted. Reconnecting to call…");
            else if (state === "disconnected") setNotice("Disconnected from media server.");
          },
          onReconnected: () => {
            setNotice("Reconnected to call.");
            void loadMeetingChatAndFiles(roomId, encryptionKey);
          },
          onConnectionQualityChanged: (participantId, quality) => {
            const mapped = mapLiveKitQuality(quality);
            setConnectionStates((current) => ({ ...current, [participantId]: mapped }));
            if (participantId === userId && (mapped === "poor" || mapped === "lost")) {
              setNotice("Your network connection is unstable. Video quality has been adapted.");
            }
          },
          onError: (err) => setError(err.message),
        });

        await session.connect(tokenResponse.data.serverUrl, tokenResponse.data.token, {
          cameraEnabled: settings?.cameraEnabled,
          microphoneEnabled: settings?.microphoneEnabled,
          videoDeviceId: settings?.videoDeviceId,
          audioDeviceId: settings?.audioDeviceId,
          encryptionKey,
        });

        if (settings?.cameraEnabled !== false) {
          const initialCameraTrack = session.getActiveVideoTrack();
          const cameraReady = await waitForCameraTrackReady(initialCameraTrack);
          const frameReady = cameraReady && initialCameraTrack
            ? await waitForVideoTrackFrame(initialCameraTrack)
            : false;
          if (!frameReady) {
            await session.setCameraEnabled(false);
            setLocalCameraEnabled(false);
            setError("Camera access succeeded, but the camera did not produce video frames. Continue without video or turn the camera on again to retry.");
          } else {
            setLocalCameraEnabled(true);
          }
        } else {
          setLocalCameraEnabled(false);
        }

        livekitSessionRef.current = session;
        callProviderRef.current = "livekit";
        setCallProvider("livekit");
        refreshLiveKitLocalStream();
        syncSelectedCameraState(session.getActiveVideoTrack(), cameraFacing, settings?.videoDeviceId);
        if (settings?.audioDeviceId) setActiveMicId(settings.audioDeviceId);
        void enumerateCallDevices().then(setAvailableDevices);
        await syncLocalDeviceState(roomId, session.isMicrophoneEnabled(), session.isCameraEnabled());
        setNotice(encryptionKey
          ? "LiveKit SFU E2EE media, WSS/HTTPS signaling, and encrypted chat/files are active. Keep the full invite link private."
          : "LiveKit SFU media is encrypted in transit (DTLS-SRTP/WSS). Join with the full invite link to enable E2EE.");
        return;
      } catch (sfuCause) {
        // Ensure a failed LiveKit handshake leaves no half-connected SFU session behind.
        livekitSessionRef.current = null;
        await session?.disconnect().catch(() => undefined);
        setRemoteStreams({});
        setConnectionStates({});
        setSpeakingByUser({});
        callProviderRef.current = "p2p";
        setCallProvider("p2p");
        setLivekitFallbackReason("livekit_connect_failed");
        const participantCount = meetingRef.current?.participants.length ?? 1;
        if (!canUseP2PFallback(participantCount)) {
          throw new Error("The LiveKit connection failed, and this group is too large for the peer-to-peer fallback. Retry when the SFU is available.");
        }
        const fallbackReason = sfuCause instanceof Error && sfuCause.message
          ? ` (${sfuCause.message})`
          : "";
        setNotice(`LiveKit could not connect${fallbackReason}; using WebRTC peer-to-peer mode.`);
      }
    } else {
      setLivekitFallbackReason(tokenResponse.data.fallbackReason ?? "livekit_not_configured");
    }

    // 3. Fallback: Local P2P WebRTC mesh with STUN/TURN
    callProviderRef.current = "p2p";
    setCallProvider("p2p");
    setP2pTransportPaths({});
    const turnAvailable = await loadIceConfiguration(roomId);
    const stream = await startLocalMedia(settings);
    await syncLocalDeviceState(
      roomId,
      getLocalTrackEnabled(stream, "audio") === true,
      getLocalTrackEnabled(stream, "video") === true,
    );
    if (!turnAvailable) {
      setNotice((prev) => prev || "Using WebRTC P2P mode (STUN configured; no TURN relay configured).");
    } else {
      setNotice((prev) => prev || "Using WebRTC P2P mode with STUN/TURN relay.");
    }
  };

  const loadMeetingChatAndFiles = async (roomId: string, encryptionKey = meetingEncryptionKey) => {
    try {
      const chatRes = await apiFetch(`/calls/${roomId}/chat`, token) as { data: ChatMessage[] };
      if (Array.isArray(chatRes?.data)) setMessages(await revealChatHistory(chatRes.data, encryptionKey));
    } catch {
      // In-memory chat fallback
    }
    try {
      const filesRes = await apiFetch(`/calls/${roomId}/files`, token) as { data: ServerMeetingFile[] };
      if (Array.isArray(filesRes?.data)) setServerFiles(filesRes.data);
    } catch {
      // Best-effort file loading
    }
  };

  const startMeeting = async (settings?: PreJoinSettings) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const encryptionKey = createMeetingEncryptionKey();
      const response = await apiFetch("/calls", token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Vidora meeting",
          type: meetingType,
          maxParticipants: meetingType === "ONE_TO_ONE" ? 2 : 50,
        }),
      }) as { data: Meeting };
      if (meetingType === "GROUP" && response.data.maxParticipants !== undefined && response.data.maxParticipants < 50) {
        setNotice(`This P2P group is limited to ${response.data.maxParticipants} participants. Configure a LiveKit SFU for larger rooms.`);
      }
      cameraOperationsRef.current.activateSession(response.data.id);
      cameraVerificationRef.current = null;
      meetingEncryptionKeyRef.current = encryptionKey;
      setMeetingEncryptionKey(encryptionKey);

      resetSignalCursor(response.data.signalCursor ?? 0);
      setCallConnectionReady(false);
      meetingRef.current = response.data;
      setMeeting(response.data);
      saveActiveMeetingSession(response.data);
      setMeetingCode(response.data.id);
      setMessages([]);
      setServerFiles([]);

      window.history.replaceState({}, "", buildMeetingInviteUrl(window.location.href, response.data.id, encryptionKey));
      await initializeCallConnection(response.data.id, settings, encryptionKey);
      setCallConnectionReady(true);
      void loadMeetingChatAndFiles(response.data.id, encryptionKey);
    } catch (cause) {
      await leaveLocalRef.current?.(true, cause instanceof Error ? cause.message : "Could not create the meeting.");
      stopMediaStream(localStreamRef.current);
      localStreamRef.current = null;
      setLocalStream(null);
      setMeetingEncryptionKey("");
      const url = new URL(window.location.href);
      url.searchParams.delete("meeting");
      url.hash = "";
      window.history.replaceState({}, "", url);
      setError(cause instanceof Error ? cause.message : "Could not create meeting or access your camera and microphone.");
    } finally {
      setBusy(false);
    }
  };

  const joinMeeting = async (settings?: PreJoinSettings) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await apiFetch(`/calls/${encodeURIComponent(meetingCode.trim())}/join`, token, { method: "POST" }) as { data: Meeting };
      cameraOperationsRef.current.activateSession(response.data.id);
      cameraVerificationRef.current = null;
      const encryptionKey = readMeetingEncryptionKey(window.location.hash) ?? meetingEncryptionKeyRef.current;
      meetingEncryptionKeyRef.current = encryptionKey;
      setMeetingEncryptionKey(encryptionKey);

      resetSignalCursor(response.data.signalCursor ?? 0);
      setCallConnectionReady(false);
      meetingRef.current = response.data;
      setMeeting(response.data);
      saveActiveMeetingSession(response.data);
      setMessages(await revealChatHistory(response.data.chat ?? [], encryptionKey));

      await initializeCallConnection(response.data.id, settings, encryptionKey);
      setCallConnectionReady(true);
      void loadMeetingChatAndFiles(response.data.id, encryptionKey);
      window.history.replaceState({}, "", buildMeetingInviteUrl(window.location.href, response.data.id, encryptionKey));
    } catch (cause) {
      await leaveLocalRef.current?.(true, cause instanceof Error ? cause.message : "Could not join the meeting.");
      stopMediaStream(localStreamRef.current);
      localStreamRef.current = null;
      setLocalStream(null);
      setError(cause instanceof Error ? cause.message : "Could not join meeting or access your camera and microphone.");
    } finally {
      setBusy(false);
    }
  };

  const handleSignal = async (signal: Signal, source: "ws" | "poll" = "poll") => {
    if (source === "poll") {
      cursor.current = Math.max(cursor.current, signal.seq);
    }
    if (seenSignals.current.has(signal.seq)) return;
    seenSignals.current.add(signal.seq);
    const activeMeeting = meetingRef.current;
    const activeEncryptionKey = meetingEncryptionKeyRef.current;

    if (signal.kind === "PARTICIPANT_JOINED") {
      const joinedId = signal.fromUserId;
      closePeerConnection(joinedId);
      missingPeerSinceRef.current.delete(joinedId);
      initialOfferRetryCountsRef.current.delete(joinedId);
      failedInitialOffersRef.current.delete(joinedId);
      setRemoteStreams((current) => { const next = { ...current }; delete next[joinedId]; return next; });
      setConnectionStates((current) => ({ ...current, [joinedId]: "connecting" }));
      setSpeakingByUser((current) => { const next = { ...current }; delete next[joinedId]; return next; });
      if (callProviderRef.current === "p2p") {
        const peer = getPeer(joinedId, true);
        const recovered = await sendPeerOffer(peer, joinedId);
        if (!recovered) {
          setError("A participant rejoined, but media negotiation failed. Retrying the initial connection.");
          initialOfferRetryControllerRef.current?.schedule(joinedId, peer, userId);
        }
      }
    } else if (signal.kind === "NEGOTIATION_RESET" && callProviderRef.current === "p2p") {
      negotiationResetControllerRef.current?.handleMessage(signal.fromUserId, signal.payload);
    } else if (signal.kind === "OFFER" && callProviderRef.current === "p2p") {
      let offerPeer: RTCPeerConnection | undefined;
      let answerController: AbortController | undefined;
      let offerContext: PeerNegotiationContext | null = null;
      try {
        if (!activeMeeting) return;
        const existingPeer = peerConnections.current.get(signal.fromUserId);
        const parsedOffer = parsePeerNegotiationDescription(signal.payload, activeMeeting.id, "offer");
        if (!parsedOffer) return;
        const offerDescription = parsedOffer.description;
        offerContext = parsedOffer.context;
        if (existingPeer) {
          peerNegotiationSupportRef.current.set(existingPeer, supportsNegotiationReset(signal.payload) ? "supported" : "unsupported");
        }
        if (
          typeof offerDescription?.sdp === "string" &&
          existingPeer &&
          answeredOfferSdpRef.current.get(existingPeer) === offerDescription.sdp &&
          (!offerContext || remoteOfferContextsRef.current.get(existingPeer)?.negotiationId === offerContext.negotiationId)
        ) return;
        const isPolite = userId < signal.fromUserId;
        const iceRestartInProgress = Boolean(peerRecoveryRef.current?.isRecovering(signal.fromUserId));
        const decision = existingPeer
          ? shouldAcceptIncomingOffer(existingPeer, isPolite, { iceRestartInProgress })
          : "accept";
        if (decision === "ignore") return;
        if (decision === "reset-and-accept") {
          closePeerConnection(signal.fromUserId);
        }
        const peer = getPeer(signal.fromUserId);
        offerPeer = peer;
        peerNegotiationSupportRef.current.set(peer, supportsNegotiationReset(signal.payload) ? "supported" : "unsupported");
        remoteOfferInProgressRef.current.add(peer);
        if (offerContext) remoteOfferContextsRef.current.set(peer, offerContext);
        else remoteOfferContextsRef.current.delete(peer);
        answeredOfferSdpRef.current.set(peer, offerDescription.sdp!);
        if (decision === "rollback") {
          await peer.setLocalDescription({ type: "rollback" });
          localOfferContextsRef.current.delete(peer);
          peerRecoveryRef.current?.clearPendingRestart(signal.fromUserId);
        }
        await peer.setRemoteDescription(offerDescription);
        if (typeof peer.getTransceivers === "function") {
          const activeVideoTrack = displayStreamRef.current?.getVideoTracks().find((track) => track.readyState !== "ended")
            ?? localStreamRef.current?.getVideoTracks().find((track) => track.readyState !== "ended")
            ?? null;
          const activeAudioTrack = localStreamRef.current?.getAudioTracks().find((track) => track.readyState !== "ended")
            ?? null;
          for (const transceiver of peer.getTransceivers()) {
            if (isTransceiverStopped(transceiver)) continue;
            const mediaKind = transceiver.sender?.track?.kind ?? transceiver.receiver?.track?.kind;
            if (mediaKind === "video" || mediaKind === "audio") {
              if (transceiver.direction === "recvonly" || transceiver.direction === "inactive") {
                try {
                  transceiver.direction = "sendrecv";
                } catch {
                  // Ignore engines where direction is locked after stop
                }
              }
              const targetTrack = mediaKind === "video" ? activeVideoTrack : activeAudioTrack;
              if (targetTrack && transceiver.sender && (!transceiver.sender.track || transceiver.sender.track.readyState === "ended")) {
                await transceiver.sender.replaceTrack(targetTrack).catch(() => undefined);
              }
            }
          }
        }
        await flushPendingIceCandidates(peer, pendingCandidates.current, signal.fromUserId);
        const answer = await peer.createAnswer(); await peer.setLocalDescription(answer);
        const answerDescription = peer.localDescription;
        if (
          peerConnections.current.get(signal.fromUserId) !== peer ||
          (peer.connectionState as RTCPeerConnectionState) === "closed"
        ) {
          remoteOfferInProgressRef.current.delete(peer);
          return;
        }
        if (
          !answerDescription ||
          answerDescription.type !== "answer" ||
          peer.signalingState !== "stable"
        ) {
          throw new Error("The peer did not reach a stable local answer state.");
        }
        answerController = new AbortController();
        incomingAnswerAbortControllersRef.current.set(signal.fromUserId, answerController);
        const answerPayload = {
          type: answerDescription.type,
          sdp: answerDescription.sdp,
          negotiationResetVersion: 1,
          ...(offerContext ?? {}),
        };
        const answerDelivery = await sendIncomingAnswerWithRecovery({
          sendAnswer: () => postSignal(signal.fromUserId, "ANSWER", answerPayload, offerContext?.roomId, true),
          canSend: () =>
            peerConnections.current.get(signal.fromUserId) === peer &&
            peer.connectionState !== "closed" &&
            peer.signalingState === "stable" &&
            peer.localDescription?.type === "answer" &&
            peer.localDescription.sdp === answerDescription.sdp,
          signal: answerController.signal,
          retryDelaysMs: INCOMING_ANSWER_RETRY_DELAYS_MS,
          context: offerContext,
          resetSupport: peerNegotiationSupportRef.current.get(peer) ?? "unknown",
          requestReset: (context) => negotiationResetControllerRef.current?.requestReset(
            signal.fromUserId,
            peer,
            context.roomId,
            context.negotiationId,
          ) ?? null,
          discardDeferredWork: () => discardDeferredPeerNegotiation(signal.fromUserId, peer),
        });
        const answerResult = answerDelivery.answer;
        if (answerResult === "cancelled") {
          if (peerConnections.current.get(signal.fromUserId) !== peer || (peer.connectionState as RTCPeerConnectionState) === "closed") {
            remoteOfferInProgressRef.current.delete(peer);
            return;
          }
          throw new Error("The peer changed while its answer was being sent.");
        }
        if (answerResult === "failed") {
          if (incomingAnswerAbortControllersRef.current.get(signal.fromUserId) === answerController) {
            incomingAnswerAbortControllersRef.current.delete(signal.fromUserId);
          }
          if (peerConnections.current.get(signal.fromUserId) === peer) {
            setRemoteStreams((current) => {
              if (!(signal.fromUserId in current)) return current;
              const next = { ...current };
              delete next[signal.fromUserId];
              return next;
            });
            setConnectionStates((current) => ({ ...current, [signal.fromUserId]: "reconnecting" }));
            if (answerDelivery.recovery === "requested") {
              setNotice("Answer delivery failed; coordinating a reset with the other participant before retrying P2P.");
            } else {
              setConnectionStates((current) => ({ ...current, [signal.fromUserId]: "failed" }));
              const support = answerDelivery.recovery === "unsupported"
                ? "unsupported"
                : peerNegotiationSupportRef.current.get(peer) ?? "unknown";
              const message = getNegotiationRecoveryFailureMessage(support);
              setError(message);
              notifyPeerOfRecoveryFailure(signal.fromUserId, peer, activeMeeting.id, message);
            }
          }
          return;
        }
        await flushPendingIceCandidates(peer, pendingCandidates.current, signal.fromUserId);
        if (incomingAnswerAbortControllersRef.current.get(signal.fromUserId) === answerController) {
          incomingAnswerAbortControllersRef.current.delete(signal.fromUserId);
        }
        negotiationResetControllerRef.current?.cancelPeer(signal.fromUserId);
        initialOfferRetryControllerRef.current?.clearPeer(signal.fromUserId);
        remoteOfferInProgressRef.current.delete(peer);
        if (peerConnections.current.get(signal.fromUserId) === peer && peer.signalingState === "stable") {
          peerOfferCoordinatorRef.current?.flush(peer);
          peerRecoveryRef.current?.handleSignalingStable(signal.fromUserId, peer);
        }
      } catch {
        if (incomingAnswerAbortControllersRef.current.get(signal.fromUserId) === answerController) {
          incomingAnswerAbortControllersRef.current.delete(signal.fromUserId);
        }
        if (offerPeer && peerConnections.current.get(signal.fromUserId) === offerPeer) {
          let recoveryRequested = false;
          if (offerContext) {
            const recoveryId = negotiationResetControllerRef.current?.requestReset(
              signal.fromUserId,
              offerPeer,
              offerContext.roomId,
              offerContext.negotiationId,
            );
            recoveryRequested = Boolean(recoveryId);
            if (!recoveryId) {
              discardDeferredPeerNegotiation(signal.fromUserId, offerPeer);
              setConnectionStates((current) => ({ ...current, [signal.fromUserId]: "failed" }));
              const message = getNegotiationRecoveryFailureMessage(peerNegotiationSupportRef.current.get(offerPeer) ?? "unknown");
              setError(message);
              notifyPeerOfRecoveryFailure(signal.fromUserId, offerPeer, offerContext.roomId, message);
            }
          } else {
            discardDeferredPeerNegotiation(signal.fromUserId, offerPeer);
            setConnectionStates((current) => ({ ...current, [signal.fromUserId]: "failed" }));
            const message = getNegotiationRecoveryFailureMessage("unsupported");
            setError(message);
            notifyPeerOfRecoveryFailure(signal.fromUserId, offerPeer, activeMeeting?.id ?? "", message);
          }
          setRemoteStreams((current) => {
            if (!(signal.fromUserId in current)) return current;
            const next = { ...current };
            delete next[signal.fromUserId];
            return next;
          });
          if (recoveryRequested) {
            setConnectionStates((current) => ({ ...current, [signal.fromUserId]: "reconnecting" }));
          }
        } else if (offerPeer) {
          remoteOfferInProgressRef.current.delete(offerPeer);
          if (peerConnections.current.get(signal.fromUserId) === offerPeer && offerPeer.signalingState === "stable") {
            peerOfferCoordinatorRef.current?.flush(offerPeer);
          }
        }
        if (offerContext && negotiationResetControllerRef.current?.getPendingRecoveryId(signal.fromUserId)) {
          setNotice("Media negotiation failed; coordinating a peer reset before retrying P2P.");
        }
      }
    } else if (signal.kind === "ANSWER" && callProviderRef.current === "p2p") {
      try {
        const peer = peerConnections.current.get(signal.fromUserId);
        const activeRoomId = meetingRef.current?.id;
        if (!peer || !activeRoomId) return;
        const parsedAnswer = parsePeerNegotiationDescription(signal.payload, activeRoomId, "answer");
        if (!parsedAnswer) return;
        peerNegotiationSupportRef.current.set(peer, supportsNegotiationReset(signal.payload) ? "supported" : "unsupported");
        const localOfferContext = localOfferContextsRef.current.get(peer);
        if (parsedAnswer.context && (
          !localOfferContext ||
          parsedAnswer.context.roomId !== localOfferContext.roomId ||
          parsedAnswer.context.negotiationId !== localOfferContext.negotiationId
        )) return;
        if (peer && peer.signalingState === "have-local-offer") {
          await peer.setRemoteDescription(parsedAnswer.description);
          await flushPendingIceCandidates(peer, pendingCandidates.current, signal.fromUserId);
          if (peerConnections.current.get(signal.fromUserId) === peer && (peer.signalingState as RTCSignalingState) === "stable") {
            negotiationResetControllerRef.current?.cancelPeer(signal.fromUserId);
            localOfferContextsRef.current.delete(peer);
            initialOfferRetryControllerRef.current?.clearPeer(signal.fromUserId);
            peerOfferCoordinatorRef.current?.flush(peer);
            peerRecoveryRef.current?.handleSignalingStable(signal.fromUserId, peer);
          }
        }
      } catch {
        // Ignore stale answer from superseded offer generation
      }
    } else if (signal.kind === "ICE" && callProviderRef.current === "p2p") {
      try {
        const peer = peerConnections.current.get(signal.fromUserId);
        const candidate = signal.payload as RTCIceCandidateInit;
        if (peer && peer.remoteDescription && peer.connectionState !== "closed") {
          await peer.addIceCandidate(candidate);
        } else if (
          (peer && peer.connectionState !== "closed") ||
          activeMeeting?.participants.some((item) => item.userId === signal.fromUserId)
        ) {
          pendingCandidates.current.set(signal.fromUserId, [...(pendingCandidates.current.get(signal.fromUserId) ?? []), candidate]);
        }
      } catch {
        // Ignore stale ICE candidate from previous connection generation
      }
    } else if (signal.kind === "CHAT") {
      const message = await revealChatMessage(signal.payload as ChatMessage, activeEncryptionKey);
      setMessages((current) => current.some((item) => item.id === message.id) ? current : [...current, message]);
      if (!isChatExpandedRef.current) {
        setUnreadChatCount((count) => count + 1);
      }
    } else if (signal.kind === "REACTION") {
      const reaction = signal.payload as { id?: string; emoji: string; senderName?: string };
      if (reaction?.emoji) {
        const id = reaction.id ?? crypto.randomUUID();
        const nextReaction: FloatingReaction = {
          id,
          emoji: reaction.emoji,
          senderName: reaction.senderName,
          xPercent: 15 + Math.floor(Math.random() * 70),
        };
        setFloatingReactions((curr) => [...curr.slice(-9), nextReaction]);
        window.setTimeout(() => {
          setFloatingReactions((curr) => curr.filter((r) => r.id !== id));
        }, 2400);
      }
    } else if (signal.kind === "FILE_SHARED") {
      const file = signal.payload as ServerMeetingFile;
      if (file?.id) {
        setServerFiles((curr) => curr.some((f) => f.id === file.id) ? curr : [file, ...curr]);
        if (file.uploaderId !== userId) {
          setNotice(`New encrypted file shared by ${file.uploaderName}.`);
        }
      }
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
      const session = livekitSessionRef.current;
      if (session) {
        await session.setScreenShareEnabled(false);
        refreshLiveKitLocalStream();
        setSharing(false);
        if (activeMeeting) void updateScreenSharingState(activeMeeting.id, false).catch(() => undefined);
      } else {
        const screen = displayStreamRef.current;
        if (screen && stopScreenShareRef.current) await stopScreenShareRef.current(screen);
      }
    } else if (signal.kind === "PARTICIPANT_STATE") {
      const participant = signal.payload as Participant;
      const reconciledParticipant = activeMeeting
        ? applyAuthoritativeMicStateToParticipant(activeMeeting.id, participant)
        : mergeAuthoritativeParticipantMuted(participant);
      setMeeting((current) => current ? { ...current, participants: current.participants.map((item) => item.userId === reconciledParticipant.userId ? reconciledParticipant : item) } : current);
    } else if (signal.kind === "MUTE_REQUEST") {
      const hadUnmuteInFlight = Boolean(
        callStateSyncQueueRef.current?.hasPendingOrInFlightUnmute() ||
        (authoritativeMicMutedRef.current?.syncState === "in_flight" && !authoritativeMicMutedRef.current.muted) ||
        authoritativeMicMutedRef.current?.muted === false,
      );
      cancelMicOperations();
      const muteGen = micOperationGenRef.current;
      localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
      updateLocalMicrophoneEnabledState(false);
      patchLocalParticipantMutedInState(true);
      if (livekitSessionRef.current) {
        void livekitSessionRef.current.setMicrophoneEnabled(false);
      }
      if (activeMeeting && (signal.payload?.forced !== true || hadUnmuteInFlight)) {
        void syncLocalMicrophoneMuteState(activeMeeting.id, false, muteGen);
      } else if (activeMeeting) {
        const nextStateGen = callStateSyncQueueRef.current?.advanceGen() ?? 0;
        authoritativeMicMutedRef.current = {
          muted: true,
          opGen: muteGen,
          stateGen: nextStateGen,
          syncState: "synced",
          reconcileAttempts: 0,
        };
      }
      setNotice(signal.payload?.forced ? "The host muted your microphone." : "The host requested that you mute your microphone.");
    } else if (signal.kind === "REMOVED" || signal.kind === "MEETING_ENDED") {
      const exitMessage = signal.kind === "REMOVED" ? "The host removed you from the meeting." : "The host ended this meeting.";
      void leaveLocalRef.current?.(false, exitMessage);
    }
  };
  const enqueueSignal = (signal: Signal, source: "ws" | "poll" = "poll") =>
    signalQueueRef.current.enqueue(() => handleSignal(signal, source));
  handleSignalRef.current = enqueueSignal;

  const reconcileRemotePeers = (participants: Participant[]) => {
    if (!callConnectionReadyRef.current || callProviderRef.current !== "p2p" || !meetingRef.current) return;
    const nowMs = Date.now();
    const activeRemoteIds = new Set(participants.map((p) => p.userId).filter((id) => id !== userId));

    for (const remoteId of new Set([
      ...missingPeerSinceRef.current.keys(),
      ...initialOfferRetryCountsRef.current.keys(),
      ...failedInitialOffersRef.current,
    ])) {
      if (!activeRemoteIds.has(remoteId)) {
        initialOfferRetryControllerRef.current?.clearPeer(remoteId);
        missingPeerSinceRef.current.delete(remoteId);
      }
    }

    for (const remoteId of activeRemoteIds) {
      let peer = peerConnections.current.get(remoteId);
      if (peer?.connectionState === "closed") {
        closePeerConnection(remoteId);
        peer = undefined;
      }
      if (peer && (peer.connectionState === "connected" || peer.remoteDescription)) {
        initialOfferRetryControllerRef.current?.clearPeer(remoteId);
        missingPeerSinceRef.current.delete(remoteId);
        continue;
      }
      if (failedInitialOffersRef.current.has(remoteId)) continue;
      if (!peer) {
        peer = getPeer(remoteId, true);
      }
      if (!isInitialNegotiationUnstarted(peer)) {
        missingPeerSinceRef.current.delete(remoteId);
        continue;
      }
      if (!missingPeerSinceRef.current.has(remoteId)) missingPeerSinceRef.current.set(remoteId, nowMs);
      initialOfferRetryControllerRef.current?.schedule(remoteId, peer, userId);
    }
  };

  const rejoinInFlightRef = useRef<Promise<boolean> | null>(null);
  const rejoinActiveRoom = async (roomId: string): Promise<boolean> => {
    if (rejoinInFlightRef.current) return rejoinInFlightRef.current;
    const task = (async () => {
      const response = await apiFetch(`/calls/${roomId}/join`, token, { method: "POST" }) as { data: Meeting };
      if (meetingRef.current?.id !== roomId) return false;
      const turnAvailable = await loadIceConfiguration(response.data.id);
      if (meetingRef.current?.id !== roomId) return false;
      if (callProviderRef.current === "p2p") {
        // Close stale peer connections before remote participants' fresh offers arrive
        // so glares cannot stall recovery, while preserving active local camera/mic tracks.
        [...peerConnections.current.keys()].forEach((remoteUserId) => closePeerConnection(remoteUserId));
      }
      resetSignalCursor(response.data.signalCursor ?? 0);
      const mergedRejoinMeeting = applyAuthoritativeMicStateAndReconcile(response.data);
      meetingRef.current = mergedRejoinMeeting;
      setMeeting(mergedRejoinMeeting);
      setMessages(await revealChatHistory(mergedRejoinMeeting.chat ?? [], meetingEncryptionKeyRef.current));
      setWsReconnectAttempt((attempt) => attempt + 1);
      setError("");
      setNotice(turnAvailable
        ? "Connection restored. Reconnecting to participants…"
        : "Connection restored using STUN. A TURN relay is required for some networks.");
      void recoverInterruptedLocalMediaRef.current?.(false);
      return true;
    })().finally(() => {
      rejoinInFlightRef.current = null;
    });
    rejoinInFlightRef.current = task;
    return task;
  };

  const reconcileAndRecoverConnections = async (reason: "online" | "network-change" | "visible" | "pageshow") => {
    const activeMeeting = meetingRef.current;
    if (!activeMeeting) return;
    unloadDispatchedRef.current = false;

    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
      setWsReconnectAttempt((attempt) => attempt + 1);
    }

    try {
      await loadIceConfiguration(activeMeeting.id);
      if (meetingRef.current?.id !== activeMeeting.id) return;
      const stateRes = await apiFetch(`/calls/${activeMeeting.id}/state`, token) as { data: Meeting };
      if (meetingRef.current?.id !== activeMeeting.id) return;
      if (stateRes?.data) {
        const mergedMeeting = applyAuthoritativeMicStateAndReconcile(stateRes.data);
        meetingRef.current = mergedMeeting;
        setMeeting(mergedMeeting);
        setMessages(await revealChatHistory(mergedMeeting.chat ?? [], meetingEncryptionKeyRef.current));
        reconcileRemotePeers(mergedMeeting.participants);
      }
    } catch (cause) {
      if (meetingRef.current?.id !== activeMeeting.id) return;
      if (cause instanceof Error && cause.message === "Join this meeting first.") {
        await rejoinActiveRoom(activeMeeting.id).catch(() => undefined);
        return;
      }
      if (cause instanceof Error && (cause.message === "This meeting has ended." || cause.message.includes("ended"))) {
        clearActiveMeetingSession();
        void leaveLocalRef.current?.(false, "This meeting has ended.");
        return;
      }
      if (cause instanceof Error && (cause.message === "You were removed from this meeting." || cause.message.includes("removed"))) {
        clearActiveMeetingSession();
        void leaveLocalRef.current?.(false, "You were removed from this meeting.");
        return;
      }
    }

    if (meetingRef.current?.id !== activeMeeting.id) return;
    if (typeof document === "undefined" || document.visibilityState === "visible") {
      await recoverInterruptedLocalMediaRef.current?.(false);
    }

    if (meetingRef.current?.id !== activeMeeting.id || callProviderRef.current !== "p2p") return;

    for (const [remoteUserId, peer] of [...peerConnections.current.entries()]) {
      try {
        if (typeof peer.setConfiguration === "function") {
          peer.setConfiguration({ iceServers: iceServersRef.current });
        }
      } catch {
        // Ignore ICE configuration update errors on closing peers.
      }
      const effectiveState = getEffectivePeerState(peer);
      if (effectiveState === "closed") {
        closePeerConnection(remoteUserId);
        const freshPeer = getPeer(remoteUserId, true);
          void sendPeerOffer(freshPeer, remoteUserId);
      } else if (
        (reason === "online" || reason === "network-change" || effectiveState === "failed") &&
        (effectiveState === "disconnected" || effectiveState === "failed")
      ) {
        if (!peerRecoveryRef.current?.isRecovering(remoteUserId)) {
          attemptIceRestart(remoteUserId, peer, {
            resetAttempts: reason === "online" || reason === "network-change",
          });
        }
      }
    }
  };

  useEffect(() => {
    if (!meeting?.id || !token || !callConnectionReady) {
      closeWebSocket(socketRef.current);
      setWsConnected(false);
      return;
    }

    let active = true;
    let pingInterval: number | null = null;
    let reconnectTimer: number | null = null;
    let ws: WebSocket | null = null;

    try {
      const wsUrl = resolveApiWebSocketUrl(`/calls/ws?roomId=${encodeURIComponent(meeting.id)}`, API_BASE_URL);

      try {
        ws = new WebSocket(wsUrl, ["vidora-token", token]);
      } catch {
        ws = new WebSocket(`${wsUrl}&token=${encodeURIComponent(token)}`);
      }

      ws.onopen = () => {
        if (!active) { closeWebSocket(ws); return; }
        socketRef.current = ws;
        setWsConnected(true);
        pingInterval = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "PING" }));
          }
        }, 25_000);
      };

      ws.onmessage = (event) => {
        if (!active) return;
        try {
          const data = JSON.parse(event.data as string) as {
            type?: string;
            signal?: Signal;
            state?: Meeting;
            message?: string;
          };
          if (data.type === "SIGNAL" && data.signal) {
            void handleSignalRef.current(data.signal, "ws");
          } else if (data.type === "STATE" && data.state) {
            const mergedState = applyAuthoritativeMicStateAndReconcile(data.state);
            setMeeting(mergedState);
            reconcileRemotePeers(mergedState.participants);
            void revealChatHistory(mergedState.chat ?? [], meetingEncryptionKeyRef.current).then(setMessages);
          } else if (data.type === "ERROR" && data.message) {
            setError(data.message);
          }
        } catch {
          // Ignore malformed WS payload
        }
      };

      ws.onclose = (event: CloseEvent) => {
        if (socketRef.current === ws) socketRef.current = null;
        if (active) setWsConnected(false);
        if (pingInterval) clearInterval(pingInterval);
        if (event?.code === 1008) {
          clearActiveMeetingSession();
          void leaveLocalRef.current?.(false, "You were removed from this meeting.");
        } else if (event?.code === 1000 && event.reason === "Meeting ended") {
          clearActiveMeetingSession();
          void leaveLocalRef.current?.(false, "The meeting was ended by the host.");
        } else if (active && reconnectTimer === null) {
          const delayMs = Math.min(1500 * Math.pow(2, Math.min(wsReconnectAttempt, 3)), 8000);
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            if (active) setWsReconnectAttempt((attempt) => attempt + 1);
          }, delayMs);
        }
      };

      ws.onerror = () => {
        if (socketRef.current === ws) socketRef.current = null;
        if (active) setWsConnected(false);
      };
    } catch {
      setWsConnected(false);
    }

    return () => {
      active = false;
      if (pingInterval) clearInterval(pingInterval);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      closeWebSocket(ws);
    };
  }, [meeting?.id, meetingEncryptionKey, token, callConnectionReady, wsReconnectAttempt]);

  useEffect(() => {
    if (!meeting || !callConnectionReady) return;
    let active = true;
    let polling = false;
    const poll = async () => {
      if (!active || polling) return;
      polling = true;
      try {
        const response = await apiFetch(`/calls/${meeting.id}/signals?after=${cursor.current}`, token) as { data: Signal[] };
        for (const signal of response.data) {
          await enqueueSignal(signal, "poll");
        }
        if (active) {
          const state = await apiFetch(`/calls/${meeting.id}/state`, token) as { data: Meeting };
          const mergedState = applyAuthoritativeMicStateAndReconcile(state.data);
          setMeeting(mergedState);
          reconcileRemotePeers(mergedState.participants);
          setMessages(await revealChatHistory(mergedState.chat ?? [], meetingEncryptionKeyRef.current));
        }
      } catch (cause) {
        if (active && cause instanceof Error && cause.message === "Join this meeting first.") {
          try {
            await rejoinActiveRoom(meeting.id);
          } catch (recoveryCause) {
            if (active) setError(recoveryCause instanceof Error ? recoveryCause.message : "Could not rejoin the meeting after the connection was interrupted.");
          }
        } else if (active && cause instanceof Error) {
          if (cause.message === "This meeting has ended." || cause.message.includes("ended")) {
            clearActiveMeetingSession();
            void leaveLocalRef.current?.(false, "This meeting has ended.");
          } else if (cause.message === "You were removed from this meeting." || cause.message.includes("removed")) {
            clearActiveMeetingSession();
            void leaveLocalRef.current?.(false, "You were removed from this meeting.");
          } else if (!cause.message.includes("Meeting not found")) {
            setError(cause.message);
          }
        }
      } finally {
        polling = false;
      }
    };
    void poll();
    const intervalMs = wsConnected ? 2500 : 700;
    const timer = window.setInterval(() => void poll(), intervalMs);
    return () => { active = false; window.clearInterval(timer); };
  }, [meeting?.id, meetingEncryptionKey, token, userId, wsConnected, callConnectionReady]);

  // Network and mobile lifecycle recovery (online, connection switch, background/screen unlock)
  useEffect(() => {
    const handleOnline = () => {
      setNotice("Network connection restored. Reconnecting to call…");
      if (meetingRef.current) {
        void loadMeetingChatAndFiles(meetingRef.current.id);
        void reconcileAndRecoverConnections("online");
      }
    };
    const handleOffline = () => {
      setNotice("Network connection lost. Waiting for connection to restore…");
      setConnectionStates((current) => {
        const next = { ...current };
        if (userId) next[userId] = "lost";
        return next;
      });
    };
    const handleNetworkChange = () => {
      if (!meetingRef.current) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      void reconcileAndRecoverConnections("network-change");
    };
    const handleVisibilityChange = () => {
      if (!meetingRef.current) return;
      if (document.visibilityState === "visible") {
        void reconcileAndRecoverConnections("visible");
      }
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      unloadDispatchedRef.current = false;
      if (event.persisted && meetingRef.current) {
        void reconcileAndRecoverConnections("pageshow");
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("pageshow", handlePageShow);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    const networkConnection = typeof navigator !== "undefined"
      ? (navigator as Navigator & { connection?: EventTarget }).connection
      : undefined;
    networkConnection?.addEventListener?.("change", handleNetworkChange);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("pageshow", handlePageShow);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      networkConnection?.removeEventListener?.("change", handleNetworkChange);
    };
  }, [meeting?.id, meetingEncryptionKey, token, userId, callConnectionReady]);

  // Browser lifecycle: dispatch unload beacon only on actual exit, not mobile bfcache suspension
  useEffect(() => {
    if (!meeting?.id) return;
    const handleUnload = (event: Event) => {
      if (!shouldDispatchUnloadLeave(event) || unloadDispatchedRef.current) return;
      unloadDispatchedRef.current = true;
      dispatchUnloadBeacon(meeting.id, token, API_BASE_URL);
    };
    window.addEventListener("beforeunload", handleUnload);
    window.addEventListener("pagehide", handleUnload);
    return () => {
      window.removeEventListener("beforeunload", handleUnload);
      window.removeEventListener("pagehide", handleUnload);
    };
  }, [meeting?.id, token]);

  // Local media interruption listener (detects OS/hardware revocations on mobile lock/calls)
  useEffect(() => {
    if (!meeting?.id || callProvider !== "p2p" || !localStream) return;
    const videoTrack = localStream.getVideoTracks()[0] ?? null;
    const audioTrack = localStream.getAudioTracks()[0] ?? null;
    const handleVideoEnded = () => {
      if (
        !meetingRef.current ||
        callProviderRef.current !== "p2p" ||
        cameraSwitchBusyRef.current ||
        sharingRef.current ||
        !localCameraEnabledRef.current ||
        localStreamRef.current?.getVideoTracks()[0] !== videoTrack
      ) {
        return;
      }
      pendingMediaRecoveryRef.current.camera = true;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        setNotice("Camera paused while in the background. Restoring when the app returns to the foreground…");
        return;
      }
      setNotice("Camera was interrupted. Restoring video…");
      void recoverInterruptedLocalMediaRef.current?.(true);
    };
    const handleAudioEnded = () => {
      if (
        !meetingRef.current ||
        callProviderRef.current !== "p2p" ||
        !localMicrophoneEnabledRef.current ||
        localStreamRef.current?.getAudioTracks()[0] !== audioTrack
      ) {
        return;
      }
      const activeRoomId = meetingRef.current.id;
      pendingMediaRecoveryRef.current.mic = true;
      updateLocalMicrophoneEnabledState(false);
      patchLocalParticipantMutedInState(true);
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        advanceMicGenForInterruption(true);
        setNotice("Microphone paused while in the background. Restoring when the app returns to the foreground…");
        void syncLocalMicrophoneMuteState(activeRoomId, false, micOperationGenRef.current);
        return;
      }
      setNotice("Microphone was interrupted. Restoring audio…");
      const recoverFn = recoverInterruptedLocalMediaRef.current;
      if (
        !recoverFn ||
        !navigator.mediaDevices?.getUserMedia ||
        localMediaRecoveryInFlightRef.current.mic ||
        manualMicOpInFlightRef.current
      ) {
        const shouldAbortInFlight = !(
          manualMicOpInFlightRef.current &&
          manualMicOpPhaseRef.current === "acquiring_or_publishing" &&
          activeManualMicOpModeRef.current === "switch"
        );
        if (shouldAbortInFlight) {
          advanceMicGenForInterruption(true);
        }
        void syncLocalMicrophoneMuteState(activeRoomId, false, micOperationGenRef.current);
        return;
      }
      void recoverFn(false);
    };

    videoTrack?.addEventListener?.("ended", handleVideoEnded);
    audioTrack?.addEventListener?.("ended", handleAudioEnded);
    return () => {
      videoTrack?.removeEventListener?.("ended", handleVideoEnded);
      audioTrack?.removeEventListener?.("ended", handleAudioEnded);
    };
  }, [localStream, meeting?.id, callProvider]);

  // Media lifecycle: device connection / disconnection
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) return;
    let effectActive = true;
    const handleDeviceChange = async () => {
      if (deviceChangeSyncInFlightRef.current) {
        deviceChangeDirtyRef.current = true;
        return;
      }
      deviceChangeSyncInFlightRef.current = true;
      try {
        do {
          deviceChangeDirtyRef.current = false;
          const devices = await enumerateCallDevices();
          if (!effectActive) return;
          setAvailableDevices(devices);
          if (cameraSwitchBusyRef.current || !meeting || sharing) return;
          const activeMeeting = meetingRef.current ?? meeting;
          const currentMicId = activeMicIdRef.current;
          if (currentMicId && !devices.audioInputs.some((d) => d.deviceId === currentMicId)) {
            setNotice("Microphone disconnected; switching to default input.");
            const defaultMic = devices.audioInputs[0]?.deviceId || "";
            setActiveMicId(defaultMic);
            activeMicIdRef.current = defaultMic;
            if (livekitSessionRef.current && defaultMic) {
              void livekitSessionRef.current.switchMicrophone(defaultMic);
            } else if (callProviderRef.current === "p2p" && (localMicrophoneEnabledRef.current || pendingMediaRecoveryRef.current.mic)) {
              pendingMediaRecoveryRef.current.mic = true;
              if (localMediaRecoveryInFlightRef.current.mic) {
                queuedMicRecoveryRef.current = true;
              } else {
                void recoverInterruptedLocalMediaRef.current?.(false);
              }
            }
          } else if (
            callProviderRef.current === "p2p" &&
            pendingMediaRecoveryRef.current.mic &&
            devices.audioInputs.length > 0
          ) {
            if (!currentMicId) {
              const defaultMic = devices.audioInputs[0]?.deviceId || "";
              if (defaultMic) {
                setActiveMicId(defaultMic);
                activeMicIdRef.current = defaultMic;
              }
            }
            setNotice("Audio input detected; restoring microphone…");
            if (localMediaRecoveryInFlightRef.current.mic) {
              queuedMicRecoveryRef.current = true;
            } else {
              void recoverInterruptedLocalMediaRef.current?.(false);
            }
          }
          const currentCameraId = activeCameraIdRef.current;
          if (currentCameraId && devices.videoInputs.length > 0 && !devices.videoInputs.some((d) => d.deviceId === currentCameraId)) {
            setNotice("Camera disconnected; switching to default video device.");
            const defaultCam = devices.videoInputs[0]?.deviceId || "";
            setActiveCameraId(defaultCam);
            activeCameraIdRef.current = defaultCam;
            if (livekitSessionRef.current && defaultCam && localCameraEnabledRef.current) {
              const operation = beginCameraOperation(activeMeeting.id);
              if (!operation) continue;
              void livekitSessionRef.current
                .switchCamera(defaultCam, inferCameraFacingMode(devices.videoInputs[0]?.label), operation.signal)
                .then(() => {
                  if (isCameraOperationCurrent(operation)) refreshLiveKitLocalStream(true);
                })
                .finally(() => finishCameraOperation(operation));
            } else if (callProviderRef.current === "p2p" && localCameraEnabledRef.current) {
              pendingMediaRecoveryRef.current.camera = true;
              void recoverInterruptedLocalMediaRef.current?.(true);
            }
          }
        } while (deviceChangeDirtyRef.current && effectActive);
      } catch {
        // Ignore device enumeration error
      } finally {
        deviceChangeSyncInFlightRef.current = false;
      }
    };

    navigator.mediaDevices.addEventListener("devicechange", handleDeviceChange);
    return () => {
      effectActive = false;
      deviceChangeDirtyRef.current = false;
      deviceChangeSyncInFlightRef.current = false;
      navigator.mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [activeMicId, activeCameraId, meeting?.id, sharing, localCameraEnabled]);

  // Browser refresh recovery on mount
  useEffect(() => {
    const saved = getActiveMeetingSession();
    if (!saved || !saved.id) return;
    if (initialRoom && initialRoom.toUpperCase() !== saved.id.toUpperCase()) {
      clearActiveMeetingSession();
      return;
    }
    let active = true;
    setMeetingCode(saved.id);
    setPrejoinState(null);
    setNotice("Resuming active call session…");
    const encryptionKey = readMeetingEncryptionKey(window.location.hash) ?? meetingEncryptionKeyRef.current;
    meetingEncryptionKeyRef.current = encryptionKey;
    setMeetingEncryptionKey(encryptionKey);
    void (async () => {
      try {
        const response = await apiFetch(`/calls/${encodeURIComponent(saved.id)}/join`, token, { method: "POST" }) as { data: Meeting };
        if (!active) return;
        const joinedLocalParticipant = response.data.participants.find((participant) => participant.userId === userId);
        const resumeSettings: CallInitializationSettings = {
          microphoneEnabled: joinedLocalParticipant?.muted === false,
          cameraEnabled: joinedLocalParticipant ? !joinedLocalParticipant.cameraOff : false,
          skipMutedMicrophoneCapture: joinedLocalParticipant?.muted !== false,
        };
        cameraOperationsRef.current.activateSession(response.data.id);
        cameraVerificationRef.current = null;
        resetSignalCursor(response.data.signalCursor ?? 0);
        setCallConnectionReady(false);
        meetingRef.current = response.data;
        setMeeting(response.data);
        setMessages(await revealChatHistory(response.data.chat ?? [], encryptionKey));
        saveActiveMeetingSession(response.data);
        await initializeCallConnection(response.data.id, resumeSettings, encryptionKey);
        if (!active) return;
        setCallConnectionReady(true);
        void loadMeetingChatAndFiles(response.data.id, encryptionKey);
        setNotice("Reconnected to meeting.");
      } catch (err) {
        if (!active) return;
        clearActiveMeetingSession();
        setError(err instanceof Error ? err.message : "Could not reconnect to active call.");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => () => {
    abortOutgoingVideoVerification();
    clearPeerMediaVerification();
    cameraOperationsRef.current.invalidate();
    cameraSwitchBusyRef.current = false;
    displayStreamRef.current?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    displayStreamRef.current = null;
    stopMediaStream(localStreamRef.current);
    [...peerConnections.current.keys()].forEach((remoteUserId) => closePeerConnection(remoteUserId));
    peerConnections.current.clear();
    dataChannels.current.clear();
    incomingFiles.current.clear();
    initialOfferRetryControllerRef.current?.clearAll();
    peerRecoveryRef.current?.clearAll();
    negotiationResetControllerRef.current?.clearAll();
    missingPeerSinceRef.current.clear();
    remoteTrackAbortControllers.current.forEach((controller) => controller.abort());
    remoteTrackAbortControllers.current.clear();
    closeWebSocket(socketRef.current);
    signalQueueRef.current.clear();
    sharedFilesRef.current.forEach((file) => URL.revokeObjectURL(file.url));
    incomingCleanupTimers.current.forEach((timer) => window.clearTimeout(timer));
    incomingCleanupTimers.current.clear();
    if (linkCopiedTimer.current !== null) window.clearTimeout(linkCopiedTimer.current);
    pendingCandidates.current.clear();
    void livekitSessionRef.current?.disconnect();
  }, []);

  const leaveLocal = async (notify = true, exitMessage = "") => {
    const roomId = notify ? (meetingRef.current?.id ?? meeting?.id) : undefined;
    meetingRef.current = null;
    abortOutgoingVideoVerification();
    clearPeerMediaVerification();
    cameraOperationsRef.current.invalidate();
    cameraSwitchBusyRef.current = false;
    cameraVerificationRef.current = null;
    unloadDispatchedRef.current = notify;
    cancelMicOperations();
    callStateSyncQueueRef.current?.reset();
    authoritativeMicMutedRef.current = null;
    pendingMediaRecoveryRef.current = { camera: false, mic: false };
    missingPeerSinceRef.current.clear();
    initialOfferRetryControllerRef.current?.clearAll();
    remoteTrackAbortControllers.current.forEach((controller) => controller.abort());
    remoteTrackAbortControllers.current.clear();
    peerRecoveryRef.current?.clearAll();
    negotiationResetControllerRef.current?.clearAll();
    closeWebSocket(socketRef.current);
    setWsConnected(false);
    if (linkCopiedTimer.current !== null) { window.clearTimeout(linkCopiedTimer.current); linkCopiedTimer.current = null; }
    const displayStream = displayStreamRef.current;
    displayStreamRef.current = null;
    setSharing(false);
    [...peerConnections.current.keys()].forEach((remoteUserId) => closePeerConnection(remoteUserId)); peerConnections.current.clear();
    displayStream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    dataChannels.current.clear(); incomingFiles.current.clear();
    incomingCleanupTimers.current.forEach((timer) => window.clearTimeout(timer)); incomingCleanupTimers.current.clear();
    resetSignalCursor();
    sharedFilesRef.current.forEach((file) => URL.revokeObjectURL(file.url)); sharedFilesRef.current = []; setSharedFiles([]);
    pendingCandidates.current.clear();
    stopMediaStream(localStreamRef.current); localStreamRef.current = null;
    void livekitSessionRef.current?.disconnect();
    livekitSessionRef.current = null;
    callProviderRef.current = "p2p";
    setCallProvider("p2p");
    pendingP2pCameraSwitchRef.current = false;
    pendingP2pDisallowDeviceIdRef.current = undefined;
    pendingP2pSourceFacingRef.current = null;
    setP2PCameraRecoveryRequired(false);
    setCameraFacing("user");
    setActiveCameraId("");
    setActiveMicId("");
    setLocalStream(null); setRemoteStreams({}); setSpeakingByUser({}); setLocalSpeaking(null); meetingRef.current = null; setMeeting(null); setCallConnectionReady(false); setWsReconnectAttempt(0); setMessages([]); setSeconds(0); setTurnRelayAvailable(false); setIceConfigLoaded(false); setP2pTransportPaths({}); setLivekitFallbackReason(null); iceServersRef.current = fallbackIceServers;
    setIsFullscreen(false);
    setShowDeviceSettings(false);
    setFloatingReactions([]);
    setServerFiles([]);
    setUnreadChatCount(0);
    setLayoutMode("grid");
    setUploadingFile(false);
    setError(exitMessage);
    if (!exitMessage) setNotice("You left the call.");
    clearActiveMeetingSession();
    const url = new URL(window.location.href); url.searchParams.delete("meeting"); url.hash = ""; window.history.replaceState({}, "", url);
    meetingEncryptionKeyRef.current = "";
    setMeetingEncryptionKey("");
    if (roomId) {
      void apiFetch(`/calls/${roomId}/leave`, token, { method: "POST" }).catch((cause: unknown) => {
        setError(cause instanceof Error ? `You left locally, but the room could not be updated: ${cause.message}` : "You left locally, but the room could not be updated.");
      });
    }
  };
  leaveLocalRef.current = leaveLocal;

  const rejoinAfterP2PCameraRecovery = async () => {
    if (!meeting || callProviderRef.current !== "p2p" || !claimP2PCameraRecoveryAttempt(p2pCameraRecoveryAttemptedRef)) return;
    const roomCode = meeting.id;
    const encryptionKey = meetingEncryptionKey;
    setBusy(true);
    try {
      await leaveLocalRef.current?.(true);
      setMeetingCode(roomCode);
      setMeetingEncryptionKey(encryptionKey);
      setPrejoinState({ active: true, isStarting: false, code: roomCode });
      setError("Camera recovery is ready. Review your devices to rejoin the call.");
    } finally {
      setBusy(false);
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

  const markP2PCameraOffAfterTrackFailure = (extraTracks: Array<MediaStreamTrack | null> = []) => {
    const videoTracks = new Set([
      ...(localStreamRef.current?.getVideoTracks() ?? []),
      ...extraTracks.filter((track): track is MediaStreamTrack => Boolean(track)),
    ]);
    for (const track of videoTracks) {
      if (track.readyState !== "ended") track.stop();
    }
    const audioOnlyStream = new MediaStream([...(localStreamRef.current?.getAudioTracks() ?? [])]);
    localStreamRef.current = audioOnlyStream;
    setLocalStream(audioOnlyStream);
    setLocalCameraEnabled(false);
    setActiveCameraId("");
    pendingP2pCameraSwitchRef.current = true;
    pendingP2pDisallowDeviceIdRef.current = undefined;
    pendingP2pSourceFacingRef.current = null;
    setMeeting((current) => current ? {
      ...current,
      participants: current.participants.map((item) => item.userId === userId ? { ...item, cameraOff: true } : item),
    } : current);
    if (meeting) {
      void apiFetch(`/calls/${meeting.id}/state`, token, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cameraOff: true }),
      }).catch(() => undefined);
    }
  };

  const markP2PCameraRecoveryRequired = (extraTracks: Array<MediaStreamTrack | null> = []) => {
    const retainedVideoTracks = new Set([
      ...(localStreamRef.current?.getVideoTracks() ?? []),
      ...extraTracks.filter((track): track is MediaStreamTrack => Boolean(track)),
    ]);
    const retainedStream = new MediaStream([
      ...(localStreamRef.current?.getAudioTracks() ?? []),
      ...[...retainedVideoTracks].filter((track) => track.readyState !== "ended"),
    ]);
    localStreamRef.current = retainedStream;
    setLocalStream(retainedStream);
    setP2PCameraRecoveryRequired(true);
    setError("A camera sender could not be restored or detached safely. Leave and rejoin the call to repair its video connections.");
  };

  type MicOperationHandle = {
    gen: number;
    controller: AbortController;
    roomId: string | null;
  };

  function updateLocalMicrophoneEnabledState(enabled: boolean) {
    localMicrophoneEnabledRef.current = enabled;
    setLocalMicrophoneEnabled(enabled);
  }

  function patchLocalParticipantMutedInState(muted: boolean) {
    setMeeting((current) => current ? {
      ...current,
      participants: current.participants.map((item) =>
        item.userId === userId ? { ...item, muted } : item),
    } : current);
  }

  function beginMicOperation(): MicOperationHandle {
    micOperationAbortRef.current?.abort();
    micOperationGenRef.current += 1;
    const controller = new AbortController();
    micOperationAbortRef.current = controller;
    return {
      gen: micOperationGenRef.current,
      controller,
      roomId: meetingRef.current?.id ?? null,
    };
  }

  function advanceMicGenForInterruption(abortInFlight = true) {
    if (abortInFlight) {
      micOperationAbortRef.current?.abort();
      micOperationAbortRef.current = null;
      activeMicRecoveryOpRef.current = null;
      activeManualMicOpRef.current = null;
      activeManualMicOpModeRef.current = null;
      manualMicOpPhaseRef.current = "none";
      localMediaRecoveryInFlightRef.current.mic = false;
      manualMicOpInFlightRef.current = false;
      queuedMicRecoveryRef.current = false;
    }
    micOperationGenRef.current += 1;
  }

  function cancelMicOperations() {
    advanceMicGenForInterruption(true);
    pendingMediaRecoveryRef.current.mic = false;
  }

  function isMicOperationCurrent(op: MicOperationHandle): boolean {
    return (
      micOperationGenRef.current === op.gen &&
      !op.controller.signal.aborted &&
      op.roomId !== null &&
      meetingRef.current?.id === op.roomId &&
      callProviderRef.current === "p2p" &&
      !livekitSessionRef.current
    );
  }

  function mergeAuthoritativeParticipantMuted(participant: Participant): Participant {
    if (callProviderRef.current !== "p2p" || livekitSessionRef.current) {
      return participant;
    }
    const currentAuth = authoritativeMicMutedRef.current;
    if (!currentAuth || participant.userId !== userId) {
      return participant;
    }
    return participant.muted === currentAuth.muted
      ? participant
      : { ...participant, muted: currentAuth.muted };
  }

  function applyAuthoritativeMicStateToParticipant(roomId: string, participant: Participant): Participant {
    if (callProviderRef.current !== "p2p" || livekitSessionRef.current || participant.userId !== userId) {
      return participant;
    }
    const currentAuth = authoritativeMicMutedRef.current;
    if (!currentAuth) {
      return participant;
    }
    const serverMuted = Boolean(participant.muted);
    if (serverMuted !== currentAuth.muted) {
      if (
        currentAuth.syncState !== "in_flight" &&
        !callStateSyncQueueRef.current?.isBusy() &&
        currentAuth.opGen === micOperationGenRef.current &&
        currentAuth.reconcileAttempts < 2
      ) {
        void syncLocalMicrophoneMuteState(roomId, !currentAuth.muted, currentAuth.opGen, {
          isReconcile: true,
        });
      }
      return { ...participant, muted: currentAuth.muted };
    }
    if (
      currentAuth.syncState === "needs_reconcile" &&
      !callStateSyncQueueRef.current?.isBusy() &&
      currentAuth.opGen === micOperationGenRef.current
    ) {
      currentAuth.syncState = "synced";
      currentAuth.reconcileAttempts = 0;
    }
    return participant;
  }

  async function syncLocalMicrophoneMuteState(
    roomId: string,
    enabled: boolean,
    opGen: number,
    options: { successNotice?: string; errorOnSyncFailure?: boolean; isReconcile?: boolean } = {},
  ) {
    if (opGen < micOperationGenRef.current) return;
    const desiredMuted = !enabled;
    const priorReconcileAttempts = options.isReconcile
      ? (authoritativeMicMutedRef.current?.reconcileAttempts ?? 0) + 1
      : 0;
    const expectedStateGen = (callStateSyncQueueRef.current?.getLatestGen() ?? 0) + 1;
    patchLocalParticipantMutedInState(desiredMuted);
    authoritativeMicMutedRef.current = {
      muted: desiredMuted,
      opGen,
      stateGen: expectedStateGen,
      syncState: "in_flight",
      reconcileAttempts: priorReconcileAttempts,
    };
    await callStateSyncQueueRef.current!.enqueue({
      roomId,
      patch: { muted: desiredMuted },
      opGen,
      isReconcile: options.isReconcile,
      reconcileAttempts: priorReconcileAttempts,
      onSuccess: (participant, meta) => {
        if (meetingRef.current?.id !== roomId) return;
        if (!meta.isLatest || micOperationGenRef.current !== opGen) {
          return;
        }
        const serverMutedMismatch = typeof participant?.muted === "boolean" && participant.muted !== desiredMuted;
        authoritativeMicMutedRef.current = {
          muted: desiredMuted,
          opGen,
          stateGen: meta.stateGen,
          syncState: serverMutedMismatch ? "needs_reconcile" : "synced",
          reconcileAttempts: serverMutedMismatch ? priorReconcileAttempts : 0,
        };
        const mergedParticipant = mergeAuthoritativeParticipantMuted(participant);
        setMeeting((current) => current ? {
          ...current,
          participants: current.participants.map((item) =>
            item.userId === userId ? mergedParticipant : item),
        } : current);
        if (options.successNotice) {
          setNotice(options.successNotice);
        }
      },
      onError: (cause, meta) => {
        if (meetingRef.current?.id !== roomId || !meta.isLatest || micOperationGenRef.current !== opGen) return;
        authoritativeMicMutedRef.current = {
          muted: desiredMuted,
          opGen,
          stateGen: meta.stateGen,
          syncState: "needs_reconcile",
          reconcileAttempts: priorReconcileAttempts,
        };
        if (options.errorOnSyncFailure) {
          setError(`${cause instanceof Error ? cause.message : "Could not sync the device state."} Your microphone was changed locally.`);
        }
      },
    });
  }

  function applyAuthoritativeMicStateAndReconcile(serverMeeting: Meeting): Meeting {
    if (callProviderRef.current !== "p2p" || livekitSessionRef.current) {
      return serverMeeting;
    }
    const currentAuth = authoritativeMicMutedRef.current;
    if (!currentAuth) {
      return serverMeeting;
    }
    const serverLocal = serverMeeting.participants.find((item) => item.userId === userId);
    if (!serverLocal) {
      return serverMeeting;
    }
    const reconciledLocal = applyAuthoritativeMicStateToParticipant(serverMeeting.id, serverLocal);
    if (reconciledLocal === serverLocal) {
      return serverMeeting;
    }
    return {
      ...serverMeeting,
      participants: serverMeeting.participants.map((item) =>
        item.userId === userId ? reconciledLocal : item),
    };
  }

  async function captureAndPublishP2PMicrophone(options: {
    op: MicOperationHandle;
    roomId: string;
    isRecovery: boolean;
    allowDefaultFallback: boolean;
    preferredDeviceId?: string;
    targetEnabled: boolean;
    successNotice: string;
    defaultFallbackNotice: string;
    preserveDeviceIdOnSuccess?: string;
  }): Promise<boolean> {
    if (!p2pAudioPublishQueueRef.current!.isIdle()) {
      await p2pAudioPublishQueueRef.current!.waitForIdle();
    }
    if (!isMicOperationCurrent(options.op)) {
      return false;
    }
    const previousStream = localStreamRef.current;
    const previousAudioTracks = previousStream?.getAudioTracks() ?? [];
    const previousLiveAudio = previousAudioTracks.find((track) => track.readyState === "live") ?? null;
    const wasPreviousLiveEnabled = Boolean(previousLiveAudio?.enabled);
    const wasUiMicEnabled = localMicrophoneEnabledRef.current;
    const renegotiateRollbackPeer = (peer: RTCPeerConnection) => {
      const entry = [...peerConnections.current.entries()].find(([, candidate]) => candidate === peer);
      return entry ? sendPeerOfferAndWait(peer, entry[0]) : Promise.resolve(false);
    };

    const handleCaptureOrPublishFailure = (errorMessage: string, rollbackOk = true) => {
      if (options.isRecovery) {
        pendingMediaRecoveryRef.current.mic = true;
        for (const oldTrack of previousAudioTracks) {
          if (oldTrack.readyState === "live") {
            oldTrack.enabled = false;
          }
        }
        updateLocalMicrophoneEnabledState(false);
        void syncLocalMicrophoneMuteState(options.roomId, false, options.op.gen);
      } else if (previousLiveAudio && previousLiveAudio.readyState === "live") {
        if (rollbackOk) {
          previousLiveAudio.enabled = wasPreviousLiveEnabled;
          updateLocalMicrophoneEnabledState(wasUiMicEnabled);
        } else {
          previousLiveAudio.enabled = false;
          pendingMediaRecoveryRef.current.mic = true;
          updateLocalMicrophoneEnabledState(false);
          void syncLocalMicrophoneMuteState(options.roomId, false, options.op.gen);
        }
      } else if (options.targetEnabled || previousAudioTracks.length > 0) {
        for (const oldTrack of previousAudioTracks) {
          if (oldTrack.readyState === "live") {
            oldTrack.enabled = false;
          }
        }
        if (previousAudioTracks.length > 0) {
          pendingMediaRecoveryRef.current.mic = true;
        }
        updateLocalMicrophoneEnabledState(false);
        if (previousAudioTracks.length > 0 || authoritativeMicMutedRef.current?.muted !== true) {
          void syncLocalMicrophoneMuteState(options.roomId, false, options.op.gen);
        }
      }
      setError(errorMessage);
    };

    let captured: Awaited<ReturnType<typeof acquireP2PAudioTrack>>;
    try {
      captured = await acquireP2PAudioTrack({
        preferredDeviceId: options.preferredDeviceId,
        allowDefaultFallback: options.allowDefaultFallback,
        signal: options.op.controller.signal,
      });
    } catch (micErr) {
      if (!isMicOperationCurrent(options.op) || micErr instanceof AudioOperationCancelledError) {
        return false;
      }
      handleCaptureOrPublishFailure(getMediaAccessError(micErr), true);
      return false;
    }

    if (!isMicOperationCurrent(options.op)) {
      stopTrackIfLive(captured.track);
      return false;
    }

    captured.track.enabled = options.targetEnabled;
    const combinedStream = new MediaStream([
      captured.track,
      ...(previousStream?.getVideoTracks().filter((track) => track.readyState !== "ended") ?? []),
    ]);

    const publishOutcome = await p2pAudioPublishQueueRef.current!.enqueue(async (): Promise<{
      ok: boolean;
      committed?: boolean;
      cancelled?: boolean;
      rollbackOk?: boolean;
      error?: string;
    }> => {
      if (!isMicOperationCurrent(options.op)) {
        return { ok: false, cancelled: true, rollbackOk: true };
      }

      const initialPublish = await publishP2PAudioTrack({
        peers: peerConnections.current.entries(),
        nextTrack: captured.track,
        stream: combinedStream,
        previousTrack: previousLiveAudio,
        signal: options.op.controller.signal,
        isCurrent: () => isMicOperationCurrent(options.op),
        renegotiatePeer: (peer, remoteUserId, signal) => sendPeerOfferAndWait(peer, remoteUserId, false, signal),
      });

      const enforceMutedRollbackTrackState = () => {
        const shouldMuteRestoredTrack =
          authoritativeMicMutedRef.current?.muted === true || !localMicrophoneEnabledRef.current;
        if (shouldMuteRestoredTrack) {
          for (const oldTrack of previousAudioTracks) {
            if (oldTrack.readyState === "live") {
              oldTrack.enabled = false;
            }
          }
        }
      };

      if (!initialPublish.ok) {
        enforceMutedRollbackTrackState();
        let rollbackOk = initialPublish.rollbackOk !== false;
        if (authoritativeMicMutedRef.current?.muted === true || !localMicrophoneEnabledRef.current) {
          // Re-run with disabled previousLiveAudio if a mute arrived while initialPublish rolled back
          const recheckRollback = await rollbackPublishedAudioPeers(
            initialPublish.replacement.outcomes,
            previousLiveAudio,
            captured.track,
            { renegotiatePeer: renegotiateRollbackPeer },
          );
          rollbackOk = rollbackOk && recheckRollback.ok;
        }
        return {
          ok: false,
          cancelled: initialPublish.cancelled,
          rollbackOk,
          error: initialPublish.error,
        };
      }

      const attachedOutcomes: OutgoingTrackPeerOutcome[] = [...initialPublish.replacement.outcomes];
      // Make combinedStream current so any peer created from here on inherits captured.track,
      // then verify bounded convergence across all active peers before stopping previousAudioTracks.
      localStreamRef.current = combinedStream;

      const MAX_RECONCILE_PASSES = 4;
      let converged = false;
      let laggingError: string | undefined;
      let laggingCancelled = false;

      for (let attempt = 0; attempt <= MAX_RECONCILE_PASSES; attempt += 1) {
        if (!isMicOperationCurrent(options.op)) {
          laggingCancelled = true;
          break;
        }
        if (captured.track.readyState !== "live") {
          laggingError = "Microphone track ended before it could be published.";
          break;
        }
        const laggingPeers: Array<[string, RTCPeerConnection]> = [];
        let duplicateError: string | undefined;
        for (const [remoteUserId, peer] of peerConnections.current.entries()) {
          if (peer.signalingState === "closed" || peer.connectionState === "closed") continue;
          const activeAudioCount = countActiveSendingSendersByKind(peer, "audio");
          if (activeAudioCount > 1) {
            duplicateError = "Duplicate outgoing audio senders detected while synchronizing participants.";
            break;
          }
          const inspection = inspectPeerTransceiverByKind(peer, "audio");
          if (
            !inspection.sender ||
            inspection.sender.transport?.state === "closed" ||
            inspection.sender.track !== captured.track ||
            inspection.needsDirectionUpgrade ||
            inspection.isUnnegotiated
          ) {
            laggingPeers.push([remoteUserId, peer]);
          }
        }
        if (duplicateError) {
          laggingError = duplicateError;
          break;
        }
        if (!laggingPeers.length) {
          converged = true;
          break;
        }
        if (attempt === MAX_RECONCILE_PASSES) {
          laggingError = "Could not finish synchronizing microphone audio across all newly joined participants.";
          break;
        }

        const laggingPublish = await publishP2PAudioTrack({
          peers: laggingPeers,
          nextTrack: captured.track,
          stream: combinedStream,
          previousTrack: previousLiveAudio,
          signal: options.op.controller.signal,
          isCurrent: () => isMicOperationCurrent(options.op),
          renegotiatePeer: (peer, remoteUserId, signal) => sendPeerOfferAndWait(peer, remoteUserId, false, signal),
        });
        attachedOutcomes.push(...laggingPublish.replacement.outcomes);
        if (!laggingPublish.ok) {
          laggingCancelled = Boolean(laggingPublish.cancelled);
          laggingError = laggingPublish.error;
          break;
        }
      }

      if (!converged || laggingCancelled || laggingError || !isMicOperationCurrent(options.op) || captured.track.readyState !== "live") {
        // Restore localStreamRef first so no peer created after this point inherits captured.track,
        // then account for every active peer that might already hold captured.track before stopping it.
        localStreamRef.current = previousStream;
        enforceMutedRollbackTrackState();

        const rollbackOutcomes: OutgoingTrackPeerOutcome[] = [...attachedOutcomes];
        const accountedPeers = new Set(
          attachedOutcomes
            .filter((outcome) => Boolean(outcome.attachedDuringAttempt && !outcome.alreadyAttached && outcome.sender))
            .map((outcome) => outcome.peer),
        );
        for (const peer of peerConnections.current.values()) {
          if (peer.signalingState === "closed" || peer.connectionState === "closed" || accountedPeers.has(peer)) {
            continue;
          }
          const sendEntries = peer.getSenders?.() ?? [];
          for (const sender of sendEntries) {
            if (sender.track === captured.track) {
              const transceiver = typeof peer.getTransceivers === "function"
                ? peer.getTransceivers().find((item) => item.sender === sender)
                : undefined;
              rollbackOutcomes.push({
                peer,
                sender,
                transceiver,
                status: "failed",
                renegotiationRequired: false,
                renegotiated: false,
                attachedDuringAttempt: "replaced",
                attachedTrack: captured.track,
              });
            }
          }
        }

        const rollback = await rollbackPublishedAudioPeers(
          rollbackOutcomes,
          previousLiveAudio,
          captured.track,
          { renegotiatePeer: renegotiateRollbackPeer },
        );
        return {
          ok: false,
          cancelled: laggingCancelled || !isMicOperationCurrent(options.op),
          rollbackOk: rollback.ok,
          error: laggingError ?? (
            captured.track.readyState !== "live"
              ? "Microphone track ended before it could be published."
              : "Microphone publishing was cancelled."
          ),
        };
      }

      for (const oldTrack of previousAudioTracks) {
        if (oldTrack !== captured.track && oldTrack.readyState !== "ended") {
          oldTrack.stop();
        }
      }
      return { ok: true, committed: true, rollbackOk: true };
    });
    if (!publishOutcome.ok) {
      stopTrackIfLive(captured.track);
      if (publishOutcome.cancelled || !isMicOperationCurrent(options.op)) {
        return false;
      }
      handleCaptureOrPublishFailure(
        publishOutcome.error ?? "Could not publish microphone audio to call participants.",
        publishOutcome.rollbackOk !== false,
      );
      return false;
    }

    // Track is already committed on peers and previous tracks were stopped; synchronize React state
    // and never stop a newly committed track merely because a newer generation arrived right after commit.
    if (localStreamRef.current === combinedStream) {
      setLocalStream(combinedStream);
    }

    const nextDeviceId = captured.deviceId ?? options.preserveDeviceIdOnSuccess;
    if (localStreamRef.current === combinedStream) {
      if (nextDeviceId) {
        setActiveMicId(nextDeviceId);
        activeMicIdRef.current = nextDeviceId;
      } else if (captured.usedDefaultFallback) {
        setActiveMicId("");
        activeMicIdRef.current = "";
      }
    }

    if (!isMicOperationCurrent(options.op)) {
      if (localStreamRef.current === combinedStream && (authoritativeMicMutedRef.current?.muted === true || !localMicrophoneEnabledRef.current)) {
        captured.track.enabled = false;
      }
      return false;
    }

    pendingMediaRecoveryRef.current.mic = false;
    updateLocalMicrophoneEnabledState(options.targetEnabled);
    setError("");
    const noticeMessage = captured.usedDefaultFallback ? options.defaultFallbackNotice : options.successNotice;
    if (activeManualMicOpRef.current === options.op) {
      manualMicOpPhaseRef.current = "syncing_state";
    }
    await syncLocalMicrophoneMuteState(options.roomId, options.targetEnabled, options.op.gen, {
      successNotice: noticeMessage,
      errorOnSyncFailure: !options.isRecovery,
    });
    return true;
  }

  const verifyOutgoingVideoAfterSwitch = async (nextTrack: MediaStreamTrack) => {
    abortOutgoingVideoVerification();
    const controller = new AbortController();
    outgoingVideoVerifyControllerRef.current = controller;
    const signal = controller.signal;

    const waitAbortable = (delayMs: number) =>
      new Promise<void>((resolve) => {
        const timeout = window.setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, delayMs);
        const onAbort = () => {
          window.clearTimeout(timeout);
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });

    const baselineByPeer = new Map<RTCPeerConnection, Awaited<ReturnType<typeof collectVideoOutboundStats>>>();
    for (const peer of peerConnections.current.values()) {
      if (isPeerConnectionClosed(peer)) continue;
      const sender = findVideoRtpSender(peer);
      if (sender) {
        baselineByPeer.set(peer, await collectVideoOutboundStats(sender));
      }
    }
    if (signal.aborted) return;

    await waitAbortable(900);

    if (
      signal.aborted ||
      !meetingRef.current ||
      callProviderRef.current !== "p2p" ||
      sharingRef.current ||
      localStreamRef.current?.getVideoTracks()[0] !== nextTrack ||
      !isTrackLive(nextTrack) ||
      !nextTrack.enabled ||
      nextTrack.muted
    ) {
      return;
    }

    for (const [remoteUserId, peer] of [...peerConnections.current.entries()]) {
      if (signal.aborted || isPeerConnectionClosed(peer)) continue;
      const connected = peer.connectionState === "connected" || peer.iceConnectionState === "connected";
      if (!connected) continue;
      const sender = findVideoRtpSender(peer);
      if (!sender || typeof sender.getStats !== "function") continue;
      const currentStats = await collectVideoOutboundStats(sender);
      if (signal.aborted || !currentStats) continue;
      const baseline = baselineByPeer.get(peer) ?? null;
      const stalled = baseline
        ? (currentStats.framesEncoded <= baseline.framesEncoded && currentStats.framesSent <= baseline.framesSent)
        : (currentStats.framesEncoded === 0 && currentStats.framesSent === 0);
      if (!stalled) continue;

      recordCameraSwitchDiagnostic({
        mode: "p2p",
        stage: "stalled-sender-detected",
        outcome: "warn",
        details: {
          track: describeVideoTrackDiagnostics(nextTrack),
          baselineStats: baseline,
          currentStats,
          senderTrackState: sender.track?.readyState ?? null,
        },
      });

      try {
        await sender.replaceTrack(null);
        await waitAbortable(60);
        if (
          signal.aborted ||
          isPeerConnectionClosed(peer) ||
          localStreamRef.current?.getVideoTracks()[0] !== nextTrack ||
          !isTrackLive(nextTrack)
        ) {
          return;
        }
        await sender.replaceTrack(nextTrack);
      } catch (pulseErr) {
        recordCameraSwitchDiagnostic({
          mode: "p2p",
          stage: "stalled-sender-pulse-error",
          outcome: "error",
          details: { error: sanitizeCameraDiagnosticError(pulseErr) },
        });
        continue;
      }

      await waitAbortable(700);
      if (
        signal.aborted ||
        isPeerConnectionClosed(peer) ||
        localStreamRef.current?.getVideoTracks()[0] !== nextTrack
      ) {
        return;
      }
      const postPulseStats = await collectVideoOutboundStats(sender);
      const stillStalled = postPulseStats
        ? (postPulseStats.framesEncoded <= currentStats.framesEncoded && postPulseStats.framesSent <= currentStats.framesSent)
        : false;
      if (stillStalled && peer.signalingState === "stable") {
        recordCameraSwitchDiagnostic({
          mode: "p2p",
          stage: "stalled-sender-renegotiate",
          outcome: "warn",
          details: { postPulseStats },
        });
        await sendPeerOffer(peer, remoteUserId);
      }
    }
  };

  const applyP2pCameraReplacement = async (
    constraintsList: MediaTrackConstraints[],
    options: {
      disallowSameDeviceId?: string;
      allowSameDeviceIdIfFacingModeMatches?: "user" | "environment";
      restoreConstraints?: MediaTrackConstraints;
      restoreConstraintsList?: MediaTrackConstraints[];
      fallbackFacing?: "user" | "environment";
      fallbackDeviceId?: string;
      enabled: boolean;
      operation: CameraOperation;
    },
  ): Promise<boolean> => {
    abortOutgoingVideoVerification();
    const currentTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
    recordCameraSwitchDiagnostic({
      mode: "p2p",
      stage: "switch-start",
      outcome: "info",
      details: {
        targetFacing: options.fallbackFacing ?? null,
        candidateCount: constraintsList.length,
        currentTrack: describeVideoTrackDiagnostics(currentTrack),
        peersBefore: collectPeerSenderDiagnostics(peerConnections.current.values()),
      },
    });
    try {
      const { nextTrack, previousTrackStopped, verification } = await acquireCameraTrackWithLockRecovery({
        constraintsList,
        currentTrack,
        disallowSameDeviceId: options.disallowSameDeviceId,
        allowSameDeviceIdIfFacingModeMatches: options.allowSameDeviceIdIfFacingModeMatches,
        restoreConstraints: options.restoreConstraints,
        restoreConstraintsList: options.restoreConstraintsList,
        signal: options.operation.signal,
      });
      if (!isCameraOperationCurrent(options.operation)) {
        if (nextTrack.readyState !== "ended") nextTrack.stop();
        return false;
      }
      cameraVerificationRef.current = verification;
      nextTrack.enabled = options.enabled;
      let replacementResult: Awaited<ReturnType<typeof replaceOutgoingVideoTrackAcrossPeers>>;
      try {
        replacementResult = await replaceOutgoingVideoTrackAcrossPeers(
          peerConnections.current.values(),
          nextTrack,
          currentTrack,
          options.operation.signal,
        );
        if (!isCameraOperationCurrent(options.operation)) {
          if (nextTrack.readyState !== "ended") nextTrack.stop();
          return false;
        }
      } catch (replaceError) {
        recordCameraSwitchDiagnostic({
          mode: "p2p",
          stage: "replace-error",
          outcome: "error",
          details: {
            error: sanitizeCameraDiagnosticError(replaceError),
            nextTrack: describeVideoTrackDiagnostics(nextTrack),
            peers: collectPeerSenderDiagnostics(peerConnections.current.values()),
          },
        });
        if (!isCameraOperationCurrent(options.operation)) {
          if (nextTrack.readyState !== "ended") nextTrack.stop();
          return false;
        }
        if (replaceError instanceof VideoTrackReplacementError) {
          if (replaceError.recoveryRequired) {
            markP2PCameraRecoveryRequired([nextTrack, currentTrack]);
            return false;
          }
          if (replaceError.allSendersDetached) {
            markP2PCameraOffAfterTrackFailure([nextTrack, currentTrack]);
            setError("Camera tracks could not be synchronized. Video was turned off for everyone; you can turn it back on to retry.");
            return false;
          }
        }
        if (nextTrack.readyState !== "ended") nextTrack.stop();
        if (previousTrackStopped) {
          let restoredTrack: MediaStreamTrack | null = null;
          const restoreCandidates = options.restoreConstraintsList?.length
            ? options.restoreConstraintsList
            : options.restoreConstraints
              ? [options.restoreConstraints]
              : [];
          if (restoreCandidates.length > 0 && typeof navigator !== "undefined" && Boolean(navigator.mediaDevices)) {
            for (const restoreConstraint of restoreCandidates) {
              let restoreStream: MediaStream | null = null;
              try {
                restoreStream = await acquireUserMediaWithTimeout({ video: restoreConstraint, audio: false }, options.operation.signal);
                if (!isCameraOperationCurrent(options.operation)) {
                  stopMediaStream(restoreStream);
                  return false;
                }
                const candidateTrack = restoreStream.getVideoTracks()[0] ?? null;
                restoredTrack = isUsableCameraTrack(candidateTrack, restoreConstraint) &&
                  await waitForCameraTrackReady(candidateTrack, undefined, options.operation.signal) &&
                  await waitForVideoTrackFrame(candidateTrack, { signal: options.operation.signal })
                  ? candidateTrack
                  : null;
                for (const track of restoreStream.getTracks()) {
                  if (track !== restoredTrack && track.readyState !== "ended") track.stop();
                }
                if (restoredTrack) break;
              } catch {
                restoreStream?.getTracks().forEach((track) => { if (track.readyState !== "ended") track.stop(); });
              }
            }
          }
          throw new CameraSwitchError(
            replaceError instanceof Error ? replaceError.message : "Could not replace camera video track.",
            { cause: replaceError, restoredTrack, previousTrackStopped: true },
          );
        }
        throw replaceError;
      }
      if (!isCameraOperationCurrent(options.operation)) {
        if (nextTrack.readyState !== "ended") nextTrack.stop();
        return false;
      }
      const combined = new MediaStream([...(localStreamRef.current?.getAudioTracks() ?? []), nextTrack]);
      const peersToRenegotiate = new Set<RTCPeerConnection>(replacementResult.peersNeedingRenegotiation);
      for (const peer of replacementResult.peersWithoutVideoSender) {
        if (peer.signalingState === "closed" || peer.connectionState === "closed") continue;
        peer.addTrack(nextTrack, combined);
        peersToRenegotiate.add(peer);
      }
      if (currentTrack && currentTrack !== nextTrack && currentTrack.readyState !== "ended") {
        currentTrack.stop();
      }
      localStreamRef.current = combined;
      setLocalStream(combined);
      setLocalCameraEnabled(options.enabled);
      syncSelectedCameraState(nextTrack, options.fallbackFacing, options.fallbackDeviceId);
      pendingP2pCameraSwitchRef.current = false;
      pendingP2pDisallowDeviceIdRef.current = undefined;
      pendingP2pSourceFacingRef.current = null;

      let renegotiatedCount = 0;
      for (const [remoteUserId, peer] of peerConnections.current.entries()) {
        if (!peersToRenegotiate.has(peer)) continue;
        if (peer.signalingState !== "closed" && peer.connectionState !== "closed") {
          const sent = await sendPeerOffer(peer, remoteUserId);
          if (sent) renegotiatedCount += 1;
        }
      }

      const activeMeeting = meetingRef.current;
      if (options.enabled && activeMeeting?.participants.some((item) => item.userId === userId && item.cameraOff)) {
        setMeeting((current) => current ? {
          ...current,
          participants: current.participants.map((item) => item.userId === userId ? { ...item, cameraOff: false } : item),
        } : current);
        void apiFetch(`/calls/${activeMeeting.id}/state`, token, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cameraOff: false }),
        }).catch(() => undefined);
      }

      recordCameraSwitchDiagnostic({
        mode: "p2p",
        stage: "replace-complete",
        outcome: "info",
        details: {
          verification,
          replacedCount: replacementResult.replacedSenders.length,
          totalActivePeers: replacementResult.totalActivePeers,
          addedMissingSenders: replacementResult.peersWithoutVideoSender.length,
          renegotiatedCount,
          nextTrack: describeVideoTrackDiagnostics(nextTrack),
          peersAfter: collectPeerSenderDiagnostics(peerConnections.current.values()),
        },
      });
      if (options.enabled) {
        void verifyOutgoingVideoAfterSwitch(nextTrack);
      }
      return true;
    } catch (cause) {
      if (!isCameraOperationCurrent(options.operation)) {
        if (cause instanceof CameraSwitchError && cause.restoredTrack && cause.restoredTrack.readyState !== "ended") cause.restoredTrack.stop();
        return false;
      }
      const previousTrackStopped = cause instanceof CameraSwitchError && cause.previousTrackStopped;
      const previousTrackUnavailable = options.enabled && !isCameraTrackHealthy(currentTrack);
      if (previousTrackStopped || previousTrackUnavailable) {
        const restoreCandidates = options.restoreConstraintsList?.length
          ? options.restoreConstraintsList
          : options.restoreConstraints
            ? [options.restoreConstraints]
            : [];
        let restoredTrack = cause instanceof CameraSwitchError ? cause.restoredTrack : null;
        if (restoredTrack && !isCameraTrackHealthy(restoredTrack) && restoredTrack !== currentTrack && restoredTrack.readyState !== "ended") {
          restoredTrack.stop();
          restoredTrack = null;
        }
        if ((!restoredTrack || !isCameraTrackHealthy(restoredTrack)) && restoreCandidates.length > 0) {
          try {
            const recovered = await acquireCameraTrackWithLockRecovery({
              constraintsList: restoreCandidates,
              currentTrack: currentTrack?.readyState === "live" ? currentTrack : null,
              signal: options.operation.signal,
            });
            restoredTrack = recovered.nextTrack;
          } catch (restoreError) {
            restoredTrack = restoreError instanceof CameraSwitchError ? restoreError.restoredTrack : null;
          }
        }
        if (restoredTrack && !isCameraTrackHealthy(restoredTrack) && restoredTrack !== currentTrack && restoredTrack.readyState !== "ended") {
          restoredTrack.stop();
          restoredTrack = null;
        }
        if (restoredTrack && isCameraTrackHealthy(restoredTrack)) {
          restoredTrack.enabled = options.enabled;
          try {
            await replaceOutgoingVideoTrackAcrossPeers(
              peerConnections.current.values(),
              restoredTrack,
              currentTrack,
              options.operation.signal,
            );
            if (!isCameraOperationCurrent(options.operation)) {
              if (restoredTrack.readyState !== "ended") restoredTrack.stop();
              return false;
            }
          } catch (replaceError) {
            if (!isCameraOperationCurrent(options.operation)) {
              if (restoredTrack.readyState !== "ended") restoredTrack.stop();
              return false;
            }
            if (replaceError instanceof VideoTrackReplacementError && replaceError.recoveryRequired) {
              markP2PCameraRecoveryRequired([restoredTrack, currentTrack]);
              return false;
            }
            if (replaceError instanceof VideoTrackReplacementError && replaceError.allSendersDetached) {
              markP2PCameraOffAfterTrackFailure([restoredTrack, currentTrack]);
              return false;
            }
            if (restoredTrack.readyState !== "ended") restoredTrack.stop();
            markP2PCameraOffAfterTrackFailure([currentTrack]);
            setError("The previous camera could not be restored. Video was turned off; choose a camera to turn it back on.");
            return false;
          }
          const restoredStream = new MediaStream([...(localStreamRef.current?.getAudioTracks() ?? []), restoredTrack]);
          localStreamRef.current = restoredStream;
          setLocalStream(restoredStream);
          cameraVerificationRef.current = getCameraTrackVerification(restoredTrack, options.restoreConstraints, true);
          syncSelectedCameraState(restoredTrack);
        } else {
          try {
            await replaceOutgoingVideoTrackAcrossPeers(
              peerConnections.current.values(),
              null,
              currentTrack,
              options.operation.signal,
            );
          } catch (replaceError) {
            if (!isCameraOperationCurrent(options.operation)) return false;
            if (replaceError instanceof VideoTrackReplacementError && replaceError.recoveryRequired) {
              markP2PCameraRecoveryRequired([currentTrack]);
              return false;
            }
          }
          markP2PCameraOffAfterTrackFailure([currentTrack]);
        }
      }
      if (!isCameraOperationCurrent(options.operation)) return false;
      const rawCause = cause instanceof CameraSwitchError ? ((cause as Error & { cause?: unknown }).cause ?? cause) : cause;
      if (rawCause instanceof CameraOperationCancelledError || options.operation.signal.aborted) return false;
      setError(getMediaAccessError(rawCause));
      return false;
    }
  };

  const recoverInterruptedLocalMedia = async (allowCameraDisableFallback = false) => {
    const activeMeeting = meetingRef.current;
    if (!activeMeeting) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      if (localCameraEnabledRef.current && !sharingRef.current && isTrackEnded(localStreamRef.current?.getVideoTracks()[0])) {
        pendingMediaRecoveryRef.current.camera = true;
      }
      if (localMicrophoneEnabledRef.current && isTrackEnded(localStreamRef.current?.getAudioTracks()[0])) {
        pendingMediaRecoveryRef.current.mic = true;
        advanceMicGenForInterruption(true);
        updateLocalMicrophoneEnabledState(false);
        patchLocalParticipantMutedInState(true);
        void syncLocalMicrophoneMuteState(activeMeeting.id, false, micOperationGenRef.current);
      }
      return;
    }

    const session = livekitSessionRef.current;
    if (session) {
      if (localCameraEnabledRef.current && !sharingRef.current && !session.getActiveVideoTrack()) {
        const ok = await session.setCameraEnabled(true);
        if (ok) refreshLiveKitLocalStream();
      }
      if (localMicrophoneEnabledRef.current) {
        const micPub = session.getRoom()?.localParticipant.getTrackPublications().find((item) => item.source === "microphone");
        const micTrack = micPub?.track?.mediaStreamTrack;
        if (!micTrack || micTrack.readyState === "ended") {
          const ok = await session.setMicrophoneEnabled(true);
          if (ok) refreshLiveKitLocalStream();
        }
      }
      pendingMediaRecoveryRef.current = { camera: false, mic: false };
      return;
    }

    if (callProviderRef.current !== "p2p") return;

    const currentAudio = localStreamRef.current?.getAudioTracks()[0] ?? null;
    const needsMicRecovery =
      pendingMediaRecoveryRef.current.mic ||
      (localMicrophoneEnabledRef.current && isTrackEnded(currentAudio));
    if (needsMicRecovery && !navigator.mediaDevices?.getUserMedia) {
      pendingMediaRecoveryRef.current.mic = true;
      advanceMicGenForInterruption(true);
      updateLocalMicrophoneEnabledState(false);
      if (authoritativeMicMutedRef.current?.muted !== true) {
        void syncLocalMicrophoneMuteState(activeMeeting.id, false, micOperationGenRef.current);
      }
    } else if (needsMicRecovery && !localMediaRecoveryInFlightRef.current.mic && !manualMicOpInFlightRef.current) {
      const op = beginMicOperation();
      activeMicRecoveryOpRef.current = op;
      localMediaRecoveryInFlightRef.current.mic = true;
      try {
        await captureAndPublishP2PMicrophone({
          op,
          roomId: activeMeeting.id,
          isRecovery: true,
          allowDefaultFallback: true,
          preferredDeviceId: activeMicIdRef.current || undefined,
          targetEnabled: true,
          successNotice: "Microphone restored.",
          defaultFallbackNotice: "Microphone restored using your default input.",
        });
      } finally {
        if (activeMicRecoveryOpRef.current === op) {
          activeMicRecoveryOpRef.current = null;
          localMediaRecoveryInFlightRef.current.mic = false;
          if (queuedMicRecoveryRef.current) {
            queuedMicRecoveryRef.current = false;
            if (
              pendingMediaRecoveryRef.current.mic &&
              !manualMicOpInFlightRef.current &&
              meetingRef.current?.id === activeMeeting.id &&
              callProviderRef.current === "p2p" &&
              !livekitSessionRef.current &&
              (typeof document === "undefined" || document.visibilityState === "visible")
            ) {
              void recoverInterruptedLocalMediaRef.current?.(allowCameraDisableFallback);
            }
          }
        }
      }
    } else if (
      pendingMediaRecoveryRef.current.mic &&
      !localMicrophoneEnabledRef.current &&
      !localMediaRecoveryInFlightRef.current.mic &&
      !manualMicOpInFlightRef.current &&
      authoritativeMicMutedRef.current?.muted !== true
    ) {
      advanceMicGenForInterruption(true);
      void syncLocalMicrophoneMuteState(activeMeeting.id, false, micOperationGenRef.current);
    }

    const currentVideo = localStreamRef.current?.getVideoTracks()[0] ?? null;
    if (
      localCameraEnabledRef.current &&
      !sharingRef.current &&
      (pendingMediaRecoveryRef.current.camera || isTrackEnded(currentVideo)) &&
      !cameraSwitchBusyRef.current &&
      !localMediaRecoveryInFlightRef.current.camera
    ) {
      const operation = beginCameraOperation(activeMeeting.id);
      if (operation) {
        localMediaRecoveryInFlightRef.current.camera = true;
        try {
          const facing = cameraFacingRef.current;
          const targetConstraints: MediaTrackConstraints[] = activeCameraIdRef.current
            ? [{ deviceId: { exact: activeCameraIdRef.current } }, { facingMode: { exact: facing } }, { facingMode: { ideal: facing } }]
            : [{ facingMode: { exact: facing } }, { facingMode: { ideal: facing } }];
          const restored = await applyP2pCameraReplacement(targetConstraints, {
            fallbackFacing: facing,
            fallbackDeviceId: activeCameraIdRef.current || undefined,
            enabled: true,
            operation,
          });
          if (restored) {
            pendingMediaRecoveryRef.current.camera = false;
            setError("");
            setNotice("Camera restored.");
          } else if (allowCameraDisableFallback && isTrackEnded(localStreamRef.current?.getVideoTracks()[0])) {
            pendingMediaRecoveryRef.current.camera = false;
            markP2PCameraOffAfterTrackFailure();
          }
        } finally {
          localMediaRecoveryInFlightRef.current.camera = false;
          finishCameraOperation(operation);
        }
      }
    }
  };
  recoverInterruptedLocalMediaRef.current = recoverInterruptedLocalMedia;

  const toggleP2PMicrophone = async () => {
    const activeMeeting = meetingRef.current;
    if (!activeMeeting) return;
    const currentlyEnabled = localMicrophoneEnabledRef.current;
    const op = beginMicOperation();
    activeManualMicOpRef.current = op;
    activeManualMicOpModeRef.current = currentlyEnabled ? "mute" : "unmute";
    manualMicOpPhaseRef.current = "acquiring_or_publishing";
    manualMicOpInFlightRef.current = true;
    try {
      if (currentlyEnabled) {
        pendingMediaRecoveryRef.current.mic = false;
        queuedMicRecoveryRef.current = false;
        setLocalTrackEnabled(localStreamRef.current, "audio", false);
        updateLocalMicrophoneEnabledState(false);
        manualMicOpPhaseRef.current = "syncing_state";
        await syncLocalMicrophoneMuteState(activeMeeting.id, false, op.gen, {
          successNotice: "Microphone muted.",
          errorOnSyncFailure: true,
        });
        return;
      }

      // Wait for any previous cancelled rollback before inspecting localStreamRef / taking ownership.
      if (!p2pAudioPublishQueueRef.current!.isIdle()) {
        await p2pAudioPublishQueueRef.current!.waitForIdle();
      }
      if (!isMicOperationCurrent(op)) return;

      const existingTrack = localStreamRef.current?.getAudioTracks().find((track) => track.readyState === "live") ?? null;
      if (existingTrack) {
        const published = await publishP2PAudioTrack({
          publishQueue: p2pAudioPublishQueueRef.current!,
          peers: peerConnections.current.entries(),
          nextTrack: existingTrack,
          stream: localStreamRef.current,
          previousTrack: existingTrack,
          signal: op.controller.signal,
          isCurrent: () => isMicOperationCurrent(op),
          renegotiatePeer: (peer, remoteUserId, signal) => sendPeerOfferAndWait(peer, remoteUserId, false, signal),
        });
        if (published.cancelled || !isMicOperationCurrent(op)) {
          existingTrack.enabled = false;
          return;
        }
        if (!published.ok) {
          existingTrack.enabled = false;
          updateLocalMicrophoneEnabledState(false);
          setError(published.error ?? "Could not attach your microphone to the call. Your microphone remains muted.");
          return;
        }
        if (existingTrack.readyState === "live") {
          existingTrack.enabled = true;
          pendingMediaRecoveryRef.current.mic = false;
          queuedMicRecoveryRef.current = false;
          updateLocalMicrophoneEnabledState(true);
          manualMicOpPhaseRef.current = "syncing_state";
          await syncLocalMicrophoneMuteState(activeMeeting.id, true, op.gen, {
            successNotice: "Microphone on.",
            errorOnSyncFailure: true,
          });
          return;
        }
      }

      await captureAndPublishP2PMicrophone({
        op,
        roomId: activeMeeting.id,
        isRecovery: false,
        allowDefaultFallback: true,
        preferredDeviceId: activeMicIdRef.current || undefined,
        targetEnabled: true,
        successNotice: "Microphone on.",
        defaultFallbackNotice: "Microphone on using your default input.",
      });
    } finally {
      if (activeManualMicOpRef.current === op) {
        activeManualMicOpRef.current = null;
        activeManualMicOpModeRef.current = null;
        manualMicOpPhaseRef.current = "none";
        manualMicOpInFlightRef.current = false;
      }
    }
  };

  const toggleMedia = async (kind: "audio" | "video") => {
    if (kind === "video" && cameraSwitchBusyRef.current) return;
    setError("");
    const session = livekitSessionRef.current;
    if (kind === "audio" && !session) {
      await toggleP2PMicrophone();
      return;
    }
    const currentEnabled = session
      ? (kind === "audio" ? session.isMicrophoneEnabled() : session.isCameraEnabled())
      : (getLocalTrackEnabled(localStreamRef.current, kind) ?? (kind === "video" && pendingP2pCameraSwitchRef.current ? false : null));
    if (currentEnabled === null) {
      setError(`No active ${kind === "audio" ? "microphone" : "camera"} track is available. Select a device or leave and rejoin the call.`);
      return;
    }

    const targetEnabled = !currentEnabled;
    let applied: boolean;
    if (session) {
      applied = kind === "audio"
        ? await session.setMicrophoneEnabled(targetEnabled)
        : await session.setCameraEnabled(targetEnabled);
    } else if (kind === "video" && targetEnabled && pendingP2pCameraSwitchRef.current && !sharing) {
      if (!meeting) return;
      const operation = beginCameraOperation(meeting.id);
      if (!operation) return;
      const disallowSameDeviceId = !activeCameraId ? pendingP2pDisallowDeviceIdRef.current : undefined;
      const targetConstraints = buildCameraSwitchConstraints({
        deviceIds: activeCameraId ? [activeCameraId] : [],
        facingMode: cameraFacing,
      });
      try {
        applied = await applyP2pCameraReplacement(targetConstraints, {
          disallowSameDeviceId,
          allowSameDeviceIdIfFacingModeMatches: cameraFacing,
          fallbackFacing: cameraFacing,
          fallbackDeviceId: activeCameraId || undefined,
          enabled: true,
          operation,
        });
        if (!isCameraOperationCurrent(operation)) return;
      } finally {
        finishCameraOperation(operation);
      }
    } else {
      applied = setLocalTrackEnabled(localStreamRef.current, kind, targetEnabled);
    }
    if (kind === "video" && targetEnabled && applied) {
      const cameraTrack = session
        ? session.getActiveVideoTrack()
        : (localStreamRef.current?.getVideoTracks()[0] ?? null);
      const cameraReady = await waitForCameraTrackReady(cameraTrack);
      if (!cameraReady) {
        if (session) await session.setCameraEnabled(false);
        else if (cameraTrack && cameraTrack.readyState === "live") cameraTrack.enabled = false;
        setLocalCameraEnabled(false);
        setError("Camera is enabled, but no video frames are arriving. The camera was turned off; retry the camera preview to recover.");
        return;
      }
    }
    if (!applied) {
      setError((prev) => prev || `Could not ${targetEnabled ? "enable" : "disable"} the ${kind === "audio" ? "microphone" : "camera"}. Check device permissions and try again.`);
      return;
    }
    if (session) refreshLiveKitLocalStream();
    if (kind === "video" && targetEnabled) {
      void enumerateCallDevices().then(setAvailableDevices);
    }

    if (kind === "audio") updateLocalMicrophoneEnabledState(targetEnabled);
    else setLocalCameraEnabled(targetEnabled);
    const patch = kind === "audio" ? { muted: !targetEnabled } : { cameraOff: !targetEnabled };
    setMeeting((current) => current ? {
      ...current,
      participants: current.participants.map((item) => item.userId === userId ? { ...item, ...patch } : item),
    } : current);

    if (!meeting) return;
    try {
      const response = await apiFetch(`/calls/${meeting.id}/state`, token, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }) as { data: Participant };
      const mergedParticipant = session
        ? response.data
        : applyAuthoritativeMicStateToParticipant(meeting.id, response.data);
      setMeeting((current) => current ? { ...current, participants: current.participants.map((item) => item.userId === userId ? mergedParticipant : item) } : current);
      setNotice(kind === "audio"
        ? (targetEnabled ? "Microphone on." : "Microphone muted.")
        : (targetEnabled && cameraVerificationRef.current === "unverified"
          ? "Camera enabled, but this browser could not confirm the selected camera. Waiting for video frames."
          : targetEnabled ? "Camera enabled. Waiting for video frames." : "Camera off."));
    } catch (cause) {
      setError(`${cause instanceof Error ? cause.message : "Could not sync the device state."} Your ${kind === "audio" ? "microphone" : "camera"} was changed locally.`);
    }
  };

  // In-call camera device switch
  const switchCameraDevice = async (deviceId: string) => {
    if (!meeting || cameraSwitchBusyRef.current) return;
    if (sharing) {
      setNotice("Stop screen sharing before switching cameras.");
      return;
    }
    const selectedOption = availableDevices.videoInputs.find((item) => item.deviceId === deviceId);
    const inferredFacing = inferCameraFacingMode(selectedOption?.label);
    const livekitSession = livekitSessionRef.current;
    const operation = beginCameraOperation(meeting.id);
    if (!operation) return;

    try {
      if (!localCameraEnabled) {
        if (livekitSession) {
          const switched = await livekitSession.switchCamera(deviceId, inferredFacing, operation.signal);
          if (!isCameraOperationCurrent(operation)) return;
          if (!switched) {
            return;
          }
        } else {
          pendingP2pCameraSwitchRef.current = true;
          pendingP2pDisallowDeviceIdRef.current = undefined;
          pendingP2pSourceFacingRef.current = null;
        }
        if (!isCameraOperationCurrent(operation)) return;
        setActiveCameraId(deviceId);
        if (inferredFacing) setCameraFacing(inferredFacing);
        setError("");
        setNotice("Camera selection saved for when you turn video back on.");
        return;
      }

      if (livekitSession) {
        const switched = await livekitSession.switchCamera(deviceId, inferredFacing, operation.signal);
        if (!isCameraOperationCurrent(operation)) return;
        if (switched) {
          cameraVerificationRef.current = livekitSession.getCameraVerification();
          setActiveCameraId(deviceId);
          if (inferredFacing) setCameraFacing(inferredFacing);
          refreshLiveKitLocalStream();
          setError("");
          setNotice(cameraVerificationRef.current === "unverified"
            ? "Camera selection changed, but this browser could not confirm it. Waiting for video frames."
            : "Camera switch applied. Waiting for video frames.");
        } else {
          refreshLiveKitLocalStream(true);
        }
        return;
      }

      const previousTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
      const previousDeviceId = previousTrack?.getSettings?.().deviceId || activeCameraId || undefined;
      const deviceConstraints = buildCameraSwitchConstraints({
        deviceIds: [deviceId],
        facingMode: inferredFacing,
      });
      const restoreConstraintsList = buildCameraSwitchConstraints({
        deviceIds: previousDeviceId ? [previousDeviceId] : [],
        facingMode: cameraFacing,
      });
      const switched = await applyP2pCameraReplacement(deviceConstraints, {
        restoreConstraints: restoreConstraintsList[0],
        restoreConstraintsList,
        fallbackFacing: inferredFacing ?? cameraFacing,
        fallbackDeviceId: deviceId,
        enabled: true,
        operation,
      });
      if (!isCameraOperationCurrent(operation)) return;
      if (switched) {
        setError("");
        setNotice(cameraVerificationRef.current === "unverified"
          ? "Camera selection changed, but this browser could not confirm it. Waiting for video frames."
          : "Camera switch applied. Waiting for video frames.");
      }
    } finally {
      finishCameraOperation(operation);
    }
  };

  // In-call microphone device switch
  const switchMicrophoneDevice = async (deviceId: string) => {
    if (livekitSessionRef.current) {
      const switched = await livekitSessionRef.current.switchMicrophone(deviceId);
      if (switched) {
        setActiveMicId(deviceId);
        refreshLiveKitLocalStream();
        setNotice("Microphone switched.");
      }
      return;
    }
    const activeMeeting = meetingRef.current;
    if (!activeMeeting) return;
    const hasLiveAudio = Boolean(localStreamRef.current?.getAudioTracks().some((track) => track.readyState === "live"));
    if (!localMicrophoneEnabledRef.current && !hasLiveAudio) {
      setActiveMicId(deviceId);
      activeMicIdRef.current = deviceId;
      setError("");
      setNotice("Microphone selection saved for when you turn audio on.");
      return;
    }
    const op = beginMicOperation();
    activeManualMicOpRef.current = op;
    activeManualMicOpModeRef.current = "switch";
    manualMicOpPhaseRef.current = "acquiring_or_publishing";
    manualMicOpInFlightRef.current = true;
    try {
      await captureAndPublishP2PMicrophone({
        op,
        roomId: activeMeeting.id,
        isRecovery: false,
        allowDefaultFallback: false,
        preferredDeviceId: deviceId,
        targetEnabled: localMicrophoneEnabledRef.current,
        successNotice: "Microphone switched.",
        defaultFallbackNotice: "Microphone switched.",
        preserveDeviceIdOnSuccess: deviceId,
      });
    } finally {
      if (activeManualMicOpRef.current === op) {
        activeManualMicOpRef.current = null;
        activeManualMicOpModeRef.current = null;
        manualMicOpPhaseRef.current = "none";
        manualMicOpInFlightRef.current = false;
      }
    }
  };

  const switchCamera = async () => {
    if (!meeting || cameraSwitchBusyRef.current) return;
    if (sharing) {
      setNotice("Stop screen sharing before switching cameras.");
      return;
    }

    const operation = beginCameraOperation(meeting.id);
    if (!operation) return;
    try {
      const freshDevices = await enumerateCallDevices();
      if (!isCameraOperationCurrent(operation)) return;
      if (freshDevices.videoInputs.length > 0 || freshDevices.audioInputs.length > 0) {
        setAvailableDevices(freshDevices);
      }
      const videoInputs = freshDevices.videoInputs.length > 0 ? freshDevices.videoInputs : availableDevices.videoInputs;
      const livekitSession = livekitSessionRef.current;
      const currentTrack = livekitSession
        ? livekitSession.getActiveVideoTrack()
        : (localStreamRef.current?.getVideoTracks()[0] ?? null);

      if (!canSwitchCameraFacing(videoInputs, currentTrack)) {
        setNotice("Front/rear camera switching is unavailable on this device.");
        return;
      }

      let currentSettings: MediaTrackSettings | undefined;
      try {
        currentSettings = currentTrack?.getSettings?.();
      } catch {
        currentSettings = undefined;
      }
      const currentDeviceId = currentSettings?.deviceId || activeCameraId || undefined;
      const currentDeviceLabel = videoInputs.find((device) => device.deviceId === currentDeviceId)?.label;
      const currentFacing = currentSettings?.facingMode === "user" || currentSettings?.facingMode === "environment"
        ? currentSettings.facingMode
        : inferCameraFacingMode(currentTrack?.label) ?? inferCameraFacingMode(currentDeviceLabel) ?? cameraFacing;
      const nextFacing = currentFacing === "user" ? "environment" : "user";
      const candidateDevices = selectCameraCandidatesForFacing(videoInputs, currentDeviceId, nextFacing, currentTrack?.label);
      const targetDevice = candidateDevices[0] ?? selectNextCameraForFacing(videoInputs, currentDeviceId, nextFacing, currentTrack?.label);

      if (!localCameraEnabled) {
        if (livekitSession) {
          const switched = await livekitSession.switchCameraFacingMode(
            nextFacing,
            candidateDevices.length > 0 ? candidateDevices.map((device) => device.deviceId) : targetDevice?.deviceId,
            operation.signal,
          );
          if (!isCameraOperationCurrent(operation)) return;
          if (!switched) {
            setError("Could not update camera preference. Check whether another camera is available.");
            return;
          }
          setCameraFacing(nextFacing);
          setActiveCameraId(targetDevice?.deviceId ?? "");
        } else {
          if (!pendingP2pCameraSwitchRef.current) {
            pendingP2pSourceFacingRef.current = cameraFacing;
          }
          pendingP2pCameraSwitchRef.current = true;
          setCameraFacing(nextFacing);
          if (targetDevice?.deviceId) {
            setActiveCameraId(targetDevice.deviceId);
            pendingP2pDisallowDeviceIdRef.current = undefined;
          } else {
            setActiveCameraId("");
            pendingP2pDisallowDeviceIdRef.current = nextFacing !== pendingP2pSourceFacingRef.current
              ? currentDeviceId
              : undefined;
          }
        }
        setError("");
        setNotice(`Selected ${nextFacing === "environment" ? "rear" : "front"} camera for when video turns back on.`);
        return;
      }

      if (livekitSession) {
        const switched = await livekitSession.switchCameraFacingMode(
          nextFacing,
          candidateDevices.length > 0 ? candidateDevices.map((device) => device.deviceId) : targetDevice?.deviceId,
          operation.signal,
        );
        if (!isCameraOperationCurrent(operation)) return;
        if (!switched) {
          setError("Could not switch camera. Check permissions or whether another camera is available.");
          refreshLiveKitLocalStream(true);
          return;
        }
        cameraVerificationRef.current = livekitSession.getCameraVerification();
        setCameraFacing(nextFacing);
        refreshLiveKitLocalStream(false, nextFacing);
        setError("");
        setNotice(cameraVerificationRef.current === "unverified"
          ? "Camera selection changed, but this browser could not confirm it. Waiting for video frames."
          : "Camera switch applied. Waiting for video frames.");
        return;
      }

      const constraintsList = buildCameraSwitchConstraints({
        deviceIds: candidateDevices.map((device) => device.deviceId),
        facingMode: nextFacing,
      });

      const restoreConstraintsList = buildCameraSwitchConstraints({
        deviceIds: currentDeviceId ? [currentDeviceId] : [],
        facingMode: currentFacing,
      });

      const switched = await applyP2pCameraReplacement(constraintsList, {
        disallowSameDeviceId: currentDeviceId,
        allowSameDeviceIdIfFacingModeMatches: nextFacing,
        restoreConstraints: restoreConstraintsList[0],
        restoreConstraintsList,
        fallbackFacing: nextFacing,
        fallbackDeviceId: targetDevice?.deviceId,
        enabled: true,
        operation,
      });
      if (!isCameraOperationCurrent(operation)) return;
      if (switched) {
        setError("");
        setNotice(cameraVerificationRef.current === "unverified"
          ? "Camera selection changed, but this browser could not confirm it. Waiting for video frames."
          : "Camera switch applied. Waiting for video frames.");
      }
    } finally {
      finishCameraOperation(operation);
    }
  };

  const stopScreenShare = async (screen: MediaStream) => {
    if (displayStreamRef.current !== screen) return;
    const livekitSession = livekitSessionRef.current;
    if (livekitSession) {
      displayStreamRef.current = null;
      screen.getTracks().forEach((track) => { track.onended = null; track.stop(); });
      await livekitSession.setScreenShareEnabled(false);
      refreshLiveKitLocalStream();
    } else {
      const camera = localStreamRef.current?.getVideoTracks()[0] ?? null;
      const screenTrack = screen.getVideoTracks()[0] ?? null;
      try {
        await replaceOutgoingVideoTrackAcrossPeers(peerConnections.current.values(), camera, screenTrack);
      } catch (cause) {
        if (cause instanceof VideoTrackReplacementError && cause.allSendersDetached) {
          displayStreamRef.current = null;
          markP2PCameraOffAfterTrackFailure([camera, screenTrack]);
          setError("Screen sharing stopped. Camera video was turned off for everyone because it could not be restored safely.");
        } else if (cause instanceof VideoTrackReplacementError && cause.recoveryRequired) {
          setSharing(true);
          markP2PCameraRecoveryRequired([camera, screenTrack]);
          return;
        } else {
          setSharing(true);
          setError("Could not stop screen sharing consistently. It remains active; leave and rejoin the call to repair video.");
          return;
        }
      }
      if (displayStreamRef.current === screen) displayStreamRef.current = null;
      screen.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    }

    setSharing(false);
    if (!livekitSession && meeting) {
      try { await updateScreenSharingState(meeting.id, false); }
      catch (cause) { setError(cause instanceof Error ? `Screen sharing stopped locally, but room state could not be updated: ${cause.message}` : "Screen sharing stopped locally, but room state could not be updated."); }
    }
  };
  stopScreenShareRef.current = stopScreenShare;

  const stopSharing = async () => {
    const livekitSession = livekitSessionRef.current;
    if (livekitSession) {
      const stopped = await livekitSession.setScreenShareEnabled(false);
      if (!stopped) {
        setError("Could not stop screen sharing. Try stopping it from the browser's screen sharing indicator.");
        return;
      }
      setSharing(false);
      refreshLiveKitLocalStream();
      setNotice("Screen sharing stopped.");
      return;
    }
    if (displayStreamRef.current) await stopScreenShare(displayStreamRef.current);
  };

  const shareScreen = async () => {
    if (!meeting || cameraSwitchBusyRef.current) return;
    if (participantScreenSharingBlocked) { setError("The host has disabled participant screen sharing in this meeting."); return; }

    if (livekitSessionRef.current) {
      const success = await livekitSessionRef.current.setScreenShareEnabled(true);
      if (success) {
        setSharing(true);
        refreshLiveKitLocalStream();
        setError("");
        setNotice("Screen sharing started.");
      }
      return;
    }

    let screen: MediaStream | null = null;
    let screenTrack: MediaStreamTrack | null = null;
    let screenStateRequested = false;
    const camera = localStreamRef.current?.getVideoTracks()[0] ?? null;
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Screen sharing is not supported by this browser.");
      screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
      screenTrack = screen.getVideoTracks()[0] ?? null;
      if (!screenTrack) throw new Error("Screen sharing did not provide a video track.");
      displayStreamRef.current = screen;
      screenStateRequested = true;
      await updateScreenSharingState(meeting.id, true);
      if (displayStreamRef.current !== screen) throw new Error("The host disabled screen sharing before it could start.");
      await replaceOutgoingVideoTrackAcrossPeers(peerConnections.current.values(), screenTrack, camera);
      setSharing(true);
      screenTrack.onended = () => { void stopScreenShare(screen!); };
      setError("");
      setNotice("Screen sharing started.");
    } catch (cause) {
      if (cause instanceof VideoTrackReplacementError && cause.recoveryRequired) {
        setSharing(true);
        markP2PCameraRecoveryRequired([camera, screenTrack]);
        return;
      }
      if (screen) {
        if (displayStreamRef.current === screen) displayStreamRef.current = null;
        screen.getTracks().forEach((track) => { track.onended = null; track.stop(); });
      }
      if (cause instanceof VideoTrackReplacementError && cause.allSendersDetached) {
        markP2PCameraOffAfterTrackFailure([camera]);
      }
      if (screenStateRequested) void updateScreenSharingState(meeting.id, false).catch(() => undefined);
      setSharing(false);
      if (cause instanceof VideoTrackReplacementError) {
        setError(cause.allSendersDetached
          ? "Screen sharing could not be synchronized. Camera video was turned off for everyone; you can turn it back on to retry."
          : "Screen sharing could not be synchronized to every participant. Leave and rejoin the call.");
      } else {
        const errName = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
        if (errName === "NotAllowedError" || errName === "AbortError") {
          setNotice("Screen sharing was cancelled or permission was denied.");
        } else if (errName === "NotFoundError") {
          setError("No screen or window source was found to share.");
        } else {
          setError(cause instanceof Error ? cause.message : "Screen sharing was not available.");
        }
      }
    }
  };

  const raiseHand = async () => {
    if (!meeting) return;
    const current = meeting.participants.find((item) => item.userId === userId)?.handRaised ?? false;
    try {
      const updated = await apiFetch(`/calls/${meeting.id}/state`, token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handRaised: !current }) }) as { data: Participant };
      if (meetingRef.current?.id !== meeting.id) return;
      const responseParticipant = applyAuthoritativeMicStateToParticipant(meeting.id, updated.data);
      setMeeting((value) => value ? {
        ...value,
        participants: value.participants.map((item) => item.userId === userId
          ? { ...item, handRaised: responseParticipant.handRaised, muted: !localMicrophoneEnabledRef.current }
          : item),
      } : value);
      setError(""); setNotice(updated.data.handRaised ? "Hand raised." : "Hand lowered.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update your raised hand."); }
  };

  const sendChat = async (event: FormEvent) => {
    event.preventDefault();
    if (!meeting || !chatDraft.trim()) return;
    if (!meetingEncryptionKey) {
      setError("Use the complete meeting invitation link to send encrypted chat messages.");
      return;
    }
    if (participantChatBlocked) {
      setError("The host has disabled participant chat in this meeting.");
      return;
    }
    const trimmed = chatDraft.trim();
    if (trimmed.length > 1000) {
      setError("Chat messages must be 1,000 characters or fewer.");
      return;
    }
    try {
      const encryptedText = await encryptMeetingText(trimmed, meetingEncryptionKey);
      await apiFetch(`/calls/${meeting.id}/chat`, token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: encryptedText }),
      });
      setChatDraft("");
      setError("");
    } catch (cause) {
      // Fallback to signal broadcast
      try {
        const encryptedText = await encryptMeetingText(trimmed, meetingEncryptionKey);
        await postSignal("ALL", "CHAT", { text: encryptedText });
        setChatDraft("");
        setError("");
      } catch {
        setError(cause instanceof Error ? cause.message : "Could not send the chat message.");
      }
    }
  };

  const sendReaction = async (emoji: string) => {
    if (!meeting) return;
    const now = Date.now();
    if (now - lastReactionSentAt < 1000) {
      setNotice("Please wait a moment before sending another reaction.");
      return;
    }
    setLastReactionSentAt(now);
    try {
      await postSignal("ALL", "REACTION", { emoji });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send reaction.");
    }
  };

  const uploadServerFile = async (file?: File) => {
    if (!file || !meeting) return;
    if (!meetingEncryptionKey) {
      setError("Use the complete meeting invitation link to share encrypted files.");
      return;
    }
    if (uploadingFile) {
      setError("Wait for the current file upload to finish.");
      return;
    }
    const DANGEROUS_EXTENSIONS = [".exe", ".bat", ".cmd", ".sh", ".scr", ".msi", ".vbs", ".ps1", ".com", ".jar"];
    const trimmedName = file.name.trim();
    const dotIndex = trimmedName.lastIndexOf(".");
    const ext = dotIndex > 0 ? trimmedName.slice(dotIndex).toLowerCase() : "";
    if (DANGEROUS_EXTENSIONS.includes(ext)) {
      setError("Executable and script files (.exe, .bat, .cmd, .sh, etc.) cannot be shared.");
      return;
    }
    if (file.size > 10 * 1024 * 1024 - 512) {
      setError("File exceeds the maximum 10 MB limit.");
      return;
    }
    if (file.size === 0) {
      setError("File cannot be empty.");
      return;
    }

    setUploadingFile(true);
    setError("");
    try {
      const encryptedFile = await encryptMeetingFile(file.name, file.type || "application/octet-stream", new Uint8Array(await file.arrayBuffer()), meetingEncryptionKey);
      const base64Data = encodeBase64(encryptedFile);

      const response = await apiFetch(`/calls/${meeting.id}/files`, token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: "encrypted-meeting-file.vdf",
          mimeType: "application/octet-stream",
          fileData: base64Data,
        }),
      }) as { data: ServerMeetingFile };

      if (response?.data) {
        setServerFiles((curr) => curr.some((f) => f.id === response.data.id) ? curr : [response.data, ...curr]);
        setNotice(`Uploaded encrypted file: ${file.name}`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload file.");
    } finally {
      setUploadingFile(false);
    }
  };

  const downloadServerFile = async (file: ServerMeetingFile) => {
    if (!meeting || downloadingFileId) return;
    setDownloadingFileId(file.id);
    setError("");
    try {
      const baseApiUrl = new URL(API_BASE_URL, window.location.origin);
      const response = await fetch(new URL(file.downloadUrl, baseApiUrl), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const errBody = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(errBody?.message || "Could not download this meeting file.");
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      let fileName = file.fileName;
      let mimeType = file.mimeType || "application/octet-stream";
      let fileBytes = bytes;
      if (isEncryptedMeetingFile(bytes)) {
        if (!meetingEncryptionKey) throw new Error("Use the complete meeting invitation link to decrypt this file.");
        const decrypted = await decryptMeetingFile(bytes, meetingEncryptionKey);
        fileName = decrypted.fileName;
        mimeType = decrypted.mimeType;
        fileBytes = decrypted.bytes;
      }
      const objectUrl = URL.createObjectURL(new Blob([fileBytes], { type: mimeType }));
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not decrypt or download this meeting file.");
    } finally {
      setDownloadingFileId(null);
    }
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
        MUTE_PARTICIPANT: "Participant muted.",
      };
      setError(""); setNotice(notices[action]);
    }
  };

  const getMeetingInviteUrl = () => {
    if (!meeting) return "";
    return buildMeetingInviteUrl(
      getMeetingInviteBaseUrl(window.location.href, import.meta.env.PROD),
      meeting.id,
      meetingEncryptionKey,
    );
  };

  const copyMeetingLink = async () => {
    const invitationUrl = getMeetingInviteUrl();
    if (!invitationUrl) return;
    try {
      await navigator.clipboard.writeText(invitationUrl);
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

  const forceMuteParticipant = async (targetUserId: string) => {
    if (!meeting) return;
    try {
      await hostAction("MUTE_PARTICIPANT", targetUserId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not mute participant.");
    }
  };

  const toggleFullscreen = () => {
    if (!gridContainerRef.current) return;
    if (!document.fullscreenElement) {
      void gridContainerRef.current.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => setIsFullscreen(false));
    } else {
      void document.exitFullscreen().then(() => setIsFullscreen(false));
    }
  };

  const currentParticipant = meeting?.participants.find((item) => item.userId === userId);
  const localDisplayStream = callProvider === "p2p" && sharing
    ? displayStreamRef.current ?? localStream
    : localStream;
  const activeCameraTrack = livekitSessionRef.current
    ? livekitSessionRef.current.getActiveVideoTrack()
    : (localStream?.getVideoTracks()[0] ?? null);
  const canSwitchCamera = canSwitchCameraFacing(availableDevices.videoInputs, activeCameraTrack);

  // Assemble participant items for the responsive video grid
  const gridParticipants: GridParticipant[] = meeting
    ? [
        {
          userId,
          name: userName,
          stream: localDisplayStream,
          onVideoStateChange: sharing ? undefined : handleLocalVideoStateChange,
          isLocal: true,
          isMuted: !localMicrophoneEnabled,
          isCameraOff: !localCameraEnabled && !sharing,
          isSpeaking: Boolean(localSpeaking),
          isHost: meeting.hostId === userId,
          isCoHost: meeting.coHostUserIds?.includes(userId),
          isHandRaised: Boolean(currentParticipant?.handRaised),
          isScreenSharing: sharing || Boolean(meeting.screenSharingUserIds?.includes(userId)),
          connectionState: "connected",
        },
        ...meeting.participants
          .filter((p) => p.userId !== userId)
          .map((p) => ({
            userId: p.userId,
            name: p.name,
            stream: remoteStreams[p.userId] ?? null,
            isLocal: false,
            isMuted: Boolean(p.muted),
            isCameraOff: Boolean(p.cameraOff) && !Boolean(meeting.screenSharingUserIds?.includes(p.userId)),
            isSpeaking: Boolean(speakingByUser[p.userId]),
            isHost: meeting.hostId === p.userId,
            isCoHost: meeting.coHostUserIds?.includes(p.userId),
            isHandRaised: Boolean(p.handRaised),
            isScreenSharing: Boolean(meeting.screenSharingUserIds?.includes(p.userId)),
            connectionState: connectionStates[p.userId] ?? (callProvider === "p2p" ? "connecting" : "connected"),
          })),
      ]
    : [];

  return (
    <section className="subpage calls-page">
      <div className="eyebrow"><span className="live-dot" /> VIDORA WORKSPACE</div>
      <h1>Live classes and calls</h1>
      <p className="muted">
        LiveKit SFU calling when configured, with WebRTC peer-to-peer fallback and secure participant authorization.
      </p>

      {error && <p role="alert">{error}</p>}
      {p2pCameraRecoveryRequired && meeting && (
        <div role="alert">
          <p>Rejoin once to repair inconsistent camera connections. This recovery will not retry automatically.</p>
          <button
            type="button"
            onClick={() => void rejoinAfterP2PCameraRecovery()}
            disabled={busy || p2pCameraRecoveryAttemptedRef.current}
          >
            {p2pCameraRecoveryAttemptedRef.current ? "Recovery already attempted" : "Leave and rejoin call"}
          </button>
        </div>
      )}
      {notice && !error && <p role="status" className="call-notice">{notice}</p>}

      {/* Pre-Join Screen Modal / View */}
      {prejoinState?.active && (
        <PreJoinPreview
          userName={userName}
          meetingCode={prejoinState.code}
          isStarting={prejoinState.isStarting}
          onJoin={(settings) => {
            const isStart = prejoinState.isStarting;
            setPrejoinState(null);
            if (isStart) void startMeeting(settings);
            else void joinMeeting(settings);
          }}
          onCancel={() => setPrejoinState(null)}
        />
      )}

      {/* Lobby: Not in a meeting and not in pre-join */}
      {!meeting && !prejoinState?.active && (
        <div className="panel call-lobby">
          <div className="call-lobby-intro">
            <span className="call-lobby-icon" aria-hidden="true">◉</span>
            <div><span className="downloads-kicker">MEET FACE TO FACE</span><h2>Start a focused session</h2><p>Open a private room or join your team with a meeting code.</p></div>
          </div>
          <div className="call-lobby-actions">
            <div className="call-lobby-start">
              <span className="call-option-label">Create a room</span>
              <p>Start a private room and share the full invite link to include its media encryption key.</p>
              <label className="call-option-label" htmlFor="call-type">Call type</label>
              <select
                id="call-type"
                value={meetingType}
                onChange={(event) => setMeetingType(event.target.value as MeetingType)}
                disabled={busy}
              >
                <option value="GROUP">Group call</option>
                <option value="ONE_TO_ONE">One-to-one call</option>
              </select>
              <button
                className="primary-button"
                disabled={busy}
                onClick={() => setPrejoinState({ active: true, isStarting: true, code: "" })}
              >
                {busy ? "Starting..." : "Start a video call"}
              </button>
            </div>
            <form className="call-lobby-join" onSubmit={(event) => {
              event.preventDefault();
              if (meetingCode.trim()) setPrejoinState({ active: true, isStarting: false, code: meetingCode.trim() });
            }}>
              <label className="call-option-label" htmlFor="meeting-code">Join with a code</label>
              <p>Enter the room code shared by your host.</p>
              <div className="call-join-input-row">
                <input
                  id="meeting-code"
                  value={meetingCode}
                  onChange={(event) => {
                    const invite = parseMeetingInvite(event.target.value);
                    setMeetingCode(invite.roomCode.toUpperCase());
                    setMeetingEncryptionKey(invite.encryptionKey ?? readMeetingEncryptionKey(window.location.hash) ?? "");
                  }}
                  maxLength={512}
                  placeholder="Paste a meeting code or full invite link"
                />
                <button className="continue-button" type="submit" disabled={busy || !meetingCode.trim()}>
                  Preview &amp; join
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* In-Meeting View */}
      {meeting && (
        <>
          <h2>{meeting.title} · {meeting.id}</h2>
          <p>
            Call duration: {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} · Room {meeting.locked ? "locked" : "open"} · Mode: {callProvider === "livekit" ? "LiveKit SFU" : "P2P Mesh"}
          </p>
          {callConnectionReady && <p role="status" className="call-encryption-status">
            {meetingEncryptionKey
              ? callProvider === "livekit"
                ? "🔒 LiveKit frame E2EE for media and client E2EE for chat/files are active (HTTPS/WSS signaling). Keep the complete invite link private."
                : "🔒 Chat and shared files are client end-to-end encrypted (AES-256-GCM). Peer media uses WebRTC DTLS-SRTP encryption over HTTPS/WSS signaling."
              : callProvider === "livekit"
                ? "🔐 Media uses LiveKit transport encryption (DTLS-SRTP) and HTTPS/WSS signaling. Join with the complete invite link to enable frame E2EE and chat/files."
                : "🔐 Peer media uses WebRTC DTLS-SRTP encryption over HTTPS/WSS signaling. Join with the complete invite link to unlock E2EE chat and files."}
          </p>}

          {iceConfigLoaded && callProvider === "p2p" && (
            <p role="status" className="call-network-status">
              {turnRelayAvailable ? "TURN relay configured for this room." : "Using STUN only. Some networks require a TURN relay."}
              {Object.entries(p2pTransportPaths)
                .filter(([participantId]) => meeting.participants.some((participant) => participant.userId === participantId))
                .map(([participantId, path]) => {
                  const participant = meeting.participants.find((entry) => entry.userId === participantId);
                  return participant ? `${participant.name}: ${path}` : path;
                })
                .join(" · ")
                .replace(/^(.+)/u, " · $1")}
              {livekitFallbackReason === "livekit_connect_failed"
                ? " · LiveKit SFU connection failed; using P2P fallback."
                : livekitFallbackReason && livekitFallbackReason !== "livekit_not_configured"
                  ? ` · LiveKit unavailable (${livekitFallbackReason}).`
                  : ""}
            </p>
          )}

          <p role="status" className="call-signaling-status" style={{ fontSize: "13px", color: wsConnected ? "#34d399" : "#fbbf24", margin: "4px 0 12px 0" }}>
            Signaling: {wsConnected ? "⚡ Real-time WebSocket (Push)" : "⏳ HTTP Polling fallback"}
          </p>

          <div className="call-meeting-invitation">
            <a
              href={getMeetingInviteUrl()}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              Open meeting invitation
            </a>
            <button type="button" className="call-secondary-button" onClick={() => void copyMeetingLink()}>
              {linkCopied ? "Link copied" : "Copy meeting link"}
            </button>
          </div>

          {/* Responsive Video Grid Container */}
          <div ref={gridContainerRef}>
            <ParticipantVideoGrid
              participants={gridParticipants}
              isFullscreen={isFullscreen}
              onToggleFullscreen={toggleFullscreen}
              floatingReactions={floatingReactions}
              layoutMode={layoutMode}
              onToggleLayoutMode={() => setLayoutMode((prev) => (prev === "presenter" ? "grid" : "presenter"))}
            />
          </div>

          {/* In-Call Controls */}
          <div className="panel call-controls" aria-label="Call controls">
            <div className="call-control-group">
              <span className="call-control-group-label">Your devices</span>
            <button
              type="button"
              aria-pressed={!localMicrophoneEnabled}
              onClick={() => void toggleMedia("audio")}
            >
              {localMicrophoneEnabled ? "Mute microphone" : "Turn microphone on"}
            </button>
            <button
              type="button"
              aria-pressed={!localCameraEnabled}
              onClick={() => void toggleMedia("video")}
              disabled={p2pCameraRecoveryRequired}
            >
              {localCameraEnabled ? "Turn camera off" : "Turn camera on"}
            </button>
            <button
              type="button"
              aria-pressed={sharing}
              onClick={() => void (sharing ? stopSharing() : shareScreen())}
              disabled={p2pCameraRecoveryRequired || (!sharing && participantScreenSharingBlocked)}
            >
              {sharing ? "Stop sharing" : participantScreenSharingBlocked ? "Screen sharing disabled" : "Share screen"}
            </button>
            <button
              type="button"
              aria-pressed={cameraFacing === "environment"}
              data-camera-facing={cameraFacing}
              onClick={() => void switchCamera()}
              disabled={p2pCameraRecoveryRequired || sharing || !canSwitchCamera}
              title={!canSwitchCamera
                ? "Front/rear camera switching is unavailable on single-camera devices."
                : `Active camera: ${cameraFacing === "environment" ? "Rear" : "Front"}. Click to switch.`}
            >
              Switch front / rear camera
            </button>
            <button
              type="button"
              onClick={() => setShowDeviceSettings((prev) => !prev)}
            >
              {showDeviceSettings ? "Hide device settings" : "⚙️ Select devices"}
            </button>
            <button
              type="button"
              aria-pressed={Boolean(currentParticipant?.handRaised)}
              onClick={() => void raiseHand()}
            >
              {currentParticipant?.handRaised ? "Lower hand" : "Raise hand"}
            </button>
            </div>
            <div className="call-control-group call-room-control-group">
              <span className="call-control-group-label">Room controls</span>
            <button
              type="button"
              className="call-leave-button"
              onClick={() => void leaveLocal()}
            >
              Leave call
            </button>
            {meeting.host && (
              <>
                <button type="button" onClick={() => void hostAction(meeting.locked ? "UNLOCK" : "LOCK")}>
                  {meeting.locked ? "Unlock meeting" : "Lock meeting"}
                </button>
                <button type="button" className="call-leave-button" onClick={() => void hostAction("END")}>
                  End meeting for all
                </button>
              </>
            )}
            {isCallModerator && (
              <>
                <button
                  type="button"
                  aria-pressed={Boolean(meeting.chatRestricted)}
                  onClick={() => void hostAction(meeting.chatRestricted ? "ALLOW_CHAT" : "RESTRICT_CHAT")}
                >
                  {meeting.chatRestricted ? "Re-enable participant chat" : "Restrict participant chat"}
                </button>
                <button
                  type="button"
                  aria-pressed={Boolean(meeting.screenSharingRestricted)}
                  onClick={() => void hostAction(meeting.screenSharingRestricted ? "ALLOW_SCREEN_SHARING" : "RESTRICT_SCREEN_SHARING")}
                >
                  {meeting.screenSharingRestricted ? "Re-enable participant screen sharing" : "Restrict participant screen sharing"}
                </button>
              </>
            )}
            </div>
          </div>

          {/* Reaction Picker Bar */}
          <div className="reaction-picker-bar" role="toolbar" aria-label="Emoji reactions">
            <span>React:</span>
            {["❤️", "👍", "👏", "🎉", "🔥", "😂"].map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="reaction-picker-btn"
                onClick={() => void sendReaction(emoji)}
                title={`Send ${emoji} reaction`}
                aria-label={`Send ${emoji} reaction`}
              >
                {emoji}
              </button>
            ))}
          </div>

          {/* In-Call Device Settings Dropdowns */}
          {showDeviceSettings && (
            <div className="in-call-device-settings" role="region" aria-label="In-call audio and video devices">
              <label htmlFor="incall-camera-select">Camera:</label>
              <select
                id="incall-camera-select"
                value={activeCameraId}
                disabled={p2pCameraRecoveryRequired || sharing}
                onChange={(e) => void switchCameraDevice(e.target.value)}
              >
                {availableDevices.videoInputs.map((cam) => (
                  <option key={cam.deviceId} value={cam.deviceId}>
                    {cam.label}
                  </option>
                ))}
              </select>

              <label htmlFor="incall-mic-select">Microphone:</label>
              <select
                id="incall-mic-select"
                value={activeMicId}
                onChange={(e) => void switchMicrophoneDevice(e.target.value)}
              >
                {availableDevices.audioInputs.map((mic) => (
                  <option key={mic.deviceId} value={mic.deviceId}>
                    {mic.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {meeting.chatRestricted && (
            <p role="status">Participant chat is restricted. The host and co-hosts can still send messages.</p>
          )}
          {!meetingEncryptionKey && <p role="status">Encrypted chat and file sharing are locked. Rejoin with the complete meeting link to decrypt and send messages or share files.</p>}
          {meeting.screenSharingRestricted && (
            <p role="status">Participant screen sharing is restricted. The host and co-hosts can still share their screen.</p>
          )}

          {/* Participants list with moderator controls */}
          <div className="panel">
            <h3>Participants ({meeting.participants.length})</h3>
            {meeting.participants.map((participant) => {
              const coHost = meeting.coHostUserIds?.includes(participant.userId) ?? false;
              const screenSharing = meeting.screenSharingUserIds?.includes(participant.userId) ?? false;
              const isLocal = participant.userId === userId;
              const participantStream = isLocal ? localStream : remoteStreams[participant.userId];
              const hasLiveMicrophone = participantStream?.getAudioTracks().some((track) => track.readyState === "live") ?? false;
              const microphone = participant.muted ? "Muted" : hasLiveMicrophone ? "On" : isLocal ? "Unavailable" : "Waiting for audio";
              const speaking = isLocal ? localSpeaking : speakingByUser[participant.userId] ?? null;
              const speakingStatus = !hasLiveMicrophone ? "No live microphone track" : speaking === null ? "Unavailable" : speaking ? "Speaking" : "Not speaking";
              const connection = isLocal ? "This device" : connectionStates[participant.userId] ?? (callProvider === "p2p" ? "connecting" : "connected");

              return (
                <article className="lesson-row call-participant" key={participant.userId}>
                  <div className="call-participant-info">
                    <strong>{participant.name}</strong>
                    {participant.userId === meeting.hostId ? " · Host" : coHost ? " · Co-host" : ""}
                    {participant.handRaised ? " · Hand raised" : ""}
                    {screenSharing ? " · Sharing screen" : ""}
                    <small>
                      Microphone: {microphone} · Camera: {participant.cameraOff ? "Off" : "On"} · Connection: {connection} · Audio: {speakingStatus}
                    </small>
                  </div>
                  {participant.userId !== userId && (
                    <div className="call-participant-actions">
                      {meeting.host && (
                        <button
                          type="button"
                          onClick={() => void hostAction(coHost ? "REVOKE_COHOST" : "ASSIGN_COHOST", participant.userId)}
                        >
                          {coHost ? "Remove co-host" : "Make co-host"}
                        </button>
                      )}
                      {isCallModerator && (
                        <>
                          <button type="button" onClick={() => void forceMuteParticipant(participant.userId)}>
                            Mute
                          </button>
                          <button type="button" onClick={() => void muteParticipant(participant.userId)}>
                            Mute request
                          </button>
                        </>
                      )}
                      {meeting.host && (
                        <button type="button" onClick={() => void hostAction("REMOVE", participant.userId)}>
                          Remove
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {/* In-Call Chat & File Transfer */}
          <div className="panel call-chat-panel">
            <div
              className="collapsible-header"
              onClick={() => {
                setIsChatExpanded((prev) => !prev);
                setUnreadChatCount(0);
              }}
            >
              <h3>
                In-call chat {unreadChatCount > 0 && <span className="unread-chat-badge">{unreadChatCount}</span>}
              </h3>
              <button
                type="button"
                className="call-secondary-button"
                style={{ minHeight: "32px", padding: "4px 10px" }}
                aria-expanded={isChatExpanded}
              >
                {isChatExpanded ? "Collapse chat" : "Expand chat"}
              </button>
            </div>

            {isChatExpanded && (
              <>
                <div style={{ maxHeight: 240, overflow: "auto", margin: "10px 0" }} aria-label="Chat messages">
                  {messages.length === 0 ? (
                    <p className="muted" style={{ fontSize: "13px" }}>No messages yet. Send a message to start the conversation.</p>
                  ) : (
                    messages.map((message) => (
                      <p key={message.id}>
                        <strong>{message.name}</strong>: {message.text} <small>{new Date(message.createdAt).toLocaleTimeString()}</small>
                      </p>
                    ))
                  )}
                </div>
                {participantChatBlocked && (
                  <p role="status">The host has disabled participant chat. You can still read existing messages.</p>
                )}
                <form className="call-chat-form" onSubmit={(event) => void sendChat(event)}>
                  <input
                    aria-label="Message"
                    value={chatDraft}
                    maxLength={1000}
                    disabled={participantChatBlocked || !meetingEncryptionKey}
                    placeholder={meetingEncryptionKey ? "Type an encrypted message..." : "Join with the full invite link to enable chat"}
                    onChange={(event) => setChatDraft(event.target.value)}
                  />
                  <button type="submit" disabled={participantChatBlocked || !meetingEncryptionKey || !chatDraft.trim()}>
                    Send
                  </button>
                </form>
                <div className="call-emoji-shortcuts" aria-label="Emoji shortcuts">
                  {["😀", "👏", "🎉"].map((emoji) => (
                    <button
                      type="button"
                      key={emoji}
                      disabled={participantChatBlocked || !meetingEncryptionKey}
                      onClick={() => setChatDraft((value) => `${value}${emoji}`)}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* Persistent Secure File Sharing */}
            <div style={{ marginTop: "20px", paddingTop: "14px", borderTop: "1px solid var(--border)" }}>
              <h4>📁 Shared files ({serverFiles.length})</h4>
              <label htmlFor="server-call-file" style={{ display: "block", marginBottom: "6px", fontSize: "13px" }}>
                Share an end-to-end encrypted file (up to 10 MB):
              </label>
              <input
                id="server-call-file"
                type="file"
                disabled={uploadingFile || !meetingEncryptionKey}
                onChange={(event) => {
                  void uploadServerFile(event.target.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
              {uploadingFile && <p style={{ fontSize: "12px", color: "var(--accent)" }}>Uploading file...</p>}

              {serverFiles.length > 0 && (
                <div style={{ marginTop: "10px" }}>
                  {serverFiles.map((file) => (
                    <p key={file.id} style={{ margin: "6px 0", fontSize: "13px" }}>
                      📄 <strong>Encrypted file</strong> ({(file.fileSize / 1024).toFixed(1)} KB) · from {file.uploaderName} ·{" "}
                      <button type="button" className="call-secondary-button" disabled={downloadingFileId !== null} onClick={() => void downloadServerFile(file)}>
                        {downloadingFileId === file.id ? "Decrypting…" : "Download & decrypt"}
                      </button>
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
