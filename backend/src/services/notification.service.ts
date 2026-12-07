import { NotificationJobStatus, NotificationType } from "@prisma/client";
import prisma from "../config/prisma.js";
import { CommentAccessError } from "./comment.service.js";

interface CommentWithRelations {
  id: string;
  userId: string;
  lessonId: string | null;
  parentId: string | null;
  status?: string;
  deletedAt?: Date | null;
  mentions?: Array<{ userId: string }>;
  parent?: { id: string; userId: string } | null;
}

/**
 * Records notification events durably inside an existing Prisma transaction.
 * Guarantees transactional atomicity with comment approval.
 */
export async function recordNotificationOutboxEvents(
  tx: any,
  comment: CommentWithRelations,
): Promise<void> {
  if (comment.deletedAt || (comment.status && comment.status !== "APPROVED")) {
    return;
  }

  // 1. Record Mention Outbox Events (excluding self-mentions and duplicates)
  if (comment.mentions && comment.mentions.length > 0) {
    const seenMentionUserIds = new Set<string>();
    for (const mention of comment.mentions) {
      if (!mention?.userId || mention.userId === comment.userId || seenMentionUserIds.has(mention.userId)) {
        continue; // Exclude self-mentions and duplicate user mentions
      }
      seenMentionUserIds.add(mention.userId);

      const idempotencyKey = `mention:${mention.userId}:${comment.id}`;
      await tx.notificationOutbox.upsert({
        where: { idempotencyKey },
        create: {
          commentId: comment.id,
          recipientUserId: mention.userId,
          actorUserId: comment.userId,
          type: NotificationType.MENTION,
          lessonId: comment.lessonId,
          idempotencyKey,
          status: NotificationJobStatus.PENDING,
        },
        update: {},
      });
    }
  }

  // 2. Record Reply Outbox Events (excluding self-replies)
  if (comment.parentId && comment.parent && comment.parent.userId) {
    if (comment.parent.userId !== comment.userId) {
      const idempotencyKey = `reply:${comment.parent.userId}:${comment.id}`;
      await tx.notificationOutbox.upsert({
        where: { idempotencyKey },
        create: {
          commentId: comment.id,
          recipientUserId: comment.parent.userId,
          actorUserId: comment.userId,
          type: NotificationType.REPLY,
          lessonId: comment.lessonId,
          idempotencyKey,
          status: NotificationJobStatus.PENDING,
        },
        update: {},
      });
    }
  }
}

export const DEFAULT_OUTBOX_LEASE_MS = 60_000; // 60 seconds lease for active processing
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000; // Heartbeat interval to renew lease during long-running tasks

/**
 * Renews the active lease for a PROCESSING job.
 * Only succeeds if the calling worker still owns the job (status is PROCESSING and attempts matches claimedAttempts).
 */
export async function renewNotificationLease(
  jobId: string,
  claimedAttempts: number,
  additionalLeaseMs: number = DEFAULT_OUTBOX_LEASE_MS,
): Promise<boolean> {
  if (!prisma.notificationOutbox?.updateMany) {
    return false;
  }

  const newLeaseExpiresAt = new Date(Date.now() + Math.max(1_000, additionalLeaseMs));
  const result = await prisma.notificationOutbox.updateMany({
    where: {
      id: jobId,
      status: NotificationJobStatus.PROCESSING,
      attempts: claimedAttempts,
    },
    data: {
      nextRunAt: newLeaseExpiresAt,
    },
  });

  return result.count === 1;
}

/**
 * Creates an active lease heartbeat that periodically extends nextRunAt while a worker is processing.
 */
export function createLeaseHeartbeat(
  jobId: string,
  claimedAttempts: number,
  leaseMs: number = DEFAULT_OUTBOX_LEASE_MS,
  intervalMs: number = DEFAULT_HEARTBEAT_INTERVAL_MS,
): { stop: () => void; isLost: () => boolean } {
  let lost = false;
  const timer = setInterval(async () => {
    try {
      const renewed = await renewNotificationLease(jobId, claimedAttempts, leaseMs);
      if (!renewed) {
        lost = true;
        clearInterval(timer);
      }
    } catch {
      // Ignore transient errors on heartbeat tick
    }
  }, Math.min(intervalMs, Math.max(1_000, Math.floor(leaseMs / 2))));

  timer.unref?.();

  return {
    stop: () => clearInterval(timer),
    isLost: () => lost,
  };
}

/**
 * Recovers stale PROCESSING outbox jobs whose lease has expired due to worker crash
 * or unexpected process termination, resetting them to PENDING for re-processing.
 * Active workers are protected because their heartbeat keeps nextRunAt in the future.
 */
export async function recoverStaleProcessingJobs(
  leaseMs: number = Number(process.env.NOTIFICATION_OUTBOX_LEASE_MS) || DEFAULT_OUTBOX_LEASE_MS,
): Promise<{ recoveredCount: number }> {
  if (!prisma.notificationOutbox?.updateMany) {
    return { recoveredCount: 0 };
  }

  const now = new Date();

  // Strictly reclaim PROCESSING jobs where nextRunAt <= now (lease genuinely expired).
  // No updatedAt fallback, protecting active workers whose task duration exceeds leaseMs.
  const result = await prisma.notificationOutbox.updateMany({
    where: {
      status: NotificationJobStatus.PROCESSING,
      nextRunAt: { lte: now },
    },
    data: {
      status: NotificationJobStatus.PENDING,
      nextRunAt: now,
      lastError: "Reclaimed after worker lease expiration or crash",
    },
  });

  return { recoveredCount: result.count };
}

/**
 * Processes pending, failed or stale PROCESSING outbox events with lease management,
 * heartbeat renewal, optimistic concurrency locking, idempotency, and exponential backoff retry.
 */
export async function processNotificationOutbox(
  batchSize = 25,
  leaseMs: number = Number(process.env.NOTIFICATION_OUTBOX_LEASE_MS) || DEFAULT_OUTBOX_LEASE_MS,
): Promise<{ processed: number; succeeded: number; failed: number }> {
  if (!prisma.notificationOutbox?.findMany) {
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  const now = new Date();
  const effectiveLeaseMs = Math.max(1_000, leaseMs);

  const pendingJobs = await prisma.notificationOutbox.findMany({
    where: {
      OR: [
        // Standard pending jobs ready for execution (do not retry terminal FAILED jobs)
        {
          status: NotificationJobStatus.PENDING,
          nextRunAt: { lte: now },
        },
        // Stale processing jobs whose lease expired without heartbeat/renewal (worker crashed or terminated)
        {
          status: NotificationJobStatus.PROCESSING,
          nextRunAt: { lte: now },
        },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: batchSize,
  });

  let succeeded = 0;
  let failed = 0;

  for (const job of pendingJobs) {
    const claimedAttempts = job.attempts + 1;
    const leaseExpiresAt = new Date(Date.now() + effectiveLeaseMs);

    // Optimistic concurrency claim to avoid worker collisions & establish lease
    const claimed = await prisma.notificationOutbox.updateMany({
      where: {
        id: job.id,
        status: job.status,
        attempts: job.attempts,
      },
      data: {
        status: NotificationJobStatus.PROCESSING,
        attempts: { increment: 1 },
        nextRunAt: leaseExpiresAt, // Establish active lease
      },
    });

    if (claimed.count === 0) {
      continue; // Claimed concurrently by another process/worker
    }

    // Active lease heartbeat: extends nextRunAt periodically during long-running work
    const heartbeat = createLeaseHeartbeat(job.id, claimedAttempts, effectiveLeaseMs);

    try {
      // Idempotently create the persistent notification
      await prisma.notification.upsert({
        where: { idempotencyKey: job.idempotencyKey },
        create: {
          recipientUserId: job.recipientUserId,
          actorUserId: job.actorUserId,
          type: job.type,
          commentId: job.commentId,
          lessonId: job.lessonId,
          idempotencyKey: job.idempotencyKey,
        },
        update: {},
      });

      // Verify ownership before marking outbox job as completed (fencing token check)
      const completed = await prisma.notificationOutbox.updateMany({
        where: {
          id: job.id,
          status: NotificationJobStatus.PROCESSING,
          attempts: claimedAttempts,
        },
        data: {
          status: NotificationJobStatus.COMPLETED,
          lastError: null,
        },
      });

      if (completed.count === 0) {
        console.warn(`[Notification Outbox] Worker lost lease for job ${job.id}; completion rejected.`);
        failed++;
        continue;
      }

      succeeded++;
    } catch (error) {
      failed++;
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Exponential backoff: 30s * 2^(attempts-1), max 1 hour
      const delayMs = Math.min(30_000 * Math.pow(2, Math.max(0, claimedAttempts - 1)), 3_600_000);
      const nextRunAt = new Date(Date.now() + delayMs);

      const nextStatus =
        claimedAttempts >= job.maxAttempts
          ? NotificationJobStatus.FAILED
          : NotificationJobStatus.PENDING;

      try {
        // Only update to FAILED/PENDING if this worker still holds the lease
        await prisma.notificationOutbox.updateMany({
          where: {
            id: job.id,
            status: NotificationJobStatus.PROCESSING,
            attempts: claimedAttempts,
          },
          data: {
            status: nextStatus,
            lastError: errorMessage,
            nextRunAt,
          },
        });
      } catch (updateErr) {
        console.error(`Failed to update outbox job ${job.id} state:`, updateErr);
      }
    } finally {
      heartbeat.stop();
    }
  }

  return { processed: pendingJobs.length, succeeded, failed };
}

/** Standalone / backward-compatible notification creator for approved comments. */
export async function createNotificationsForApprovedComment(commentId: string): Promise<void> {
  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    select: {
      id: true,
      userId: true,
      lessonId: true,
      parentId: true,
      status: true,
      deletedAt: true,
      mentions: {
        select: {
          userId: true,
        },
      },
      parent: {
        select: {
          id: true,
          userId: true,
        },
      },
    },
  });

  if (!comment || comment.status !== "APPROVED" || comment.deletedAt) {
    return;
  }

  if (prisma.notificationOutbox) {
    await prisma.$transaction(async (tx) => {
      await recordNotificationOutboxEvents(tx, comment);
    });
    await processNotificationOutbox();
  } else {
    // Direct fallback if outbox is not available
    if (comment.mentions && comment.mentions.length > 0) {
      for (const mention of comment.mentions) {
        if (mention.userId === comment.userId) continue;
        const idempotencyKey = `mention:${mention.userId}:${comment.id}`;
        await prisma.notification.upsert({
          where: { idempotencyKey },
          create: {
            recipientUserId: mention.userId,
            actorUserId: comment.userId,
            type: NotificationType.MENTION,
            commentId: comment.id,
            lessonId: comment.lessonId,
            idempotencyKey,
          },
          update: {},
        });
      }
    }

    if (comment.parentId && comment.parent && comment.parent.userId) {
      if (comment.parent.userId !== comment.userId) {
        const idempotencyKey = `reply:${comment.parent.userId}:${comment.id}`;
        await prisma.notification.upsert({
          where: { idempotencyKey },
          create: {
            recipientUserId: comment.parent.userId,
            actorUserId: comment.userId,
            type: NotificationType.REPLY,
            commentId: comment.id,
            lessonId: comment.lessonId,
            idempotencyKey,
          },
          update: {},
        });
      }
    }
  }
}

export interface ListNotificationsOptions {
  cursor?: string;
  limit?: number;
  type?: "ALL" | "MENTION" | "REPLY";
}

export interface NotificationFeedItem {
  id: string;
  type: "MENTION" | "REPLY";
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
  commentId: string | null;
  comment: string;
  commentCreatedAt: Date;
  lesson: { id: string; title: string; course?: { id: string; title: string } | null } | null;
  author: { id: string; name: string; username: string; avatarUrl: string | null };
  parentCommentId?: string | null;
}

export interface PaginatedNotificationsResult {
  items: NotificationFeedItem[];
  nextCursor: string | null;
  hasMore: boolean;
  totalUnread: number;
}

/** Lists the authenticated user's persisted notifications with pagination and sorting. */
export async function listUserNotifications(
  userId: string,
  options: ListNotificationsOptions = {},
): Promise<PaginatedNotificationsResult> {
  const limit = Math.min(Math.max(1, options.limit ?? 20), 50);

  const whereClause = {
    recipientUserId: userId,
    ...(options.type && options.type !== "ALL"
      ? { type: options.type as NotificationType }
      : {}),
  };

  const [rawItems, totalUnread] = await Promise.all([
    prisma.notification.findMany({
      where: whereClause,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(options.cursor
        ? {
            cursor: { id: options.cursor },
            skip: 1,
          }
        : {}),
      select: {
        id: true,
        type: true,
        isRead: true,
        readAt: true,
        createdAt: true,
        commentId: true,
        comment: {
          select: {
            id: true,
            content: true,
            createdAt: true,
            parentId: true,
            status: true,
            deletedAt: true,
          },
        },
        lesson: {
          select: {
            id: true,
            title: true,
            course: {
              select: {
                id: true,
                title: true,
              },
            },
          },
        },
        actor: {
          select: {
            id: true,
            name: true,
            username: true,
            avatarUrl: true,
          },
        },
      },
    }),
    prisma.notification.count({
      where: { recipientUserId: userId, isRead: false },
    }),
  ]);

  const hasMore = rawItems.length > limit;
  const pageItems = hasMore ? rawItems.slice(0, limit) : rawItems;

  const items: NotificationFeedItem[] = pageItems.map((n) => {
    const commentState = n.comment as {
      id?: string;
      content?: string;
      createdAt?: Date;
      parentId?: string | null;
      status?: string;
      deletedAt?: Date | null;
    } | null;
    let displayContent = "[comment deleted]";
    if (commentState) {
      if (commentState.deletedAt) {
        displayContent = commentState.content === "[hidden by moderation]"
          ? "[hidden by moderation]"
          : "[comment deleted]";
      } else if (commentState.status === "REJECTED") {
        displayContent = "[removed by moderation]";
      } else if (commentState.status === "PENDING") {
        displayContent = "[updated comment awaiting review]";
      } else {
        displayContent = commentState.content ?? "[comment deleted]";
      }
    }

    return {
      id: n.id,
      type: n.type,
      isRead: n.isRead,
      readAt: n.readAt,
      createdAt: n.createdAt,
      commentId: n.commentId,
      comment: displayContent,
      commentCreatedAt: n.comment?.createdAt ?? n.createdAt,
      lesson: n.lesson
        ? {
            id: n.lesson.id,
            title: n.lesson.title,
            ...(n.lesson.course ? { course: { id: n.lesson.course.id, title: n.lesson.course.title } } : {}),
          }
        : null,
      author: n.actor
        ? { id: n.actor.id, name: n.actor.name, username: n.actor.username, avatarUrl: n.actor.avatarUrl }
        : { id: "unknown", name: "Former User", username: "deleted", avatarUrl: null },
      parentCommentId: n.comment?.parentId ?? null,
    };
  });

  const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].id : null;

  return {
    items,
    nextCursor,
    hasMore,
    totalUnread,
  };
}

/** Returns the count of unread notifications for a user. */
export async function getUnreadNotificationCount(userId: string): Promise<number> {
  return prisma.notification.count({
    where: { recipientUserId: userId, isRead: false },
  });
}

/** Marks a single notification as read, ensuring ownership validation. */
export async function markNotificationAsRead(userId: string, notificationId: string) {
  const existing = await prisma.notification.findUnique({
    where: { id: notificationId },
    select: { id: true, recipientUserId: true, isRead: true },
  });

  if (!existing || existing.recipientUserId !== userId) {
    throw new CommentAccessError("Notification not found.", 404);
  }

  if (existing.isRead) {
    return existing;
  }

  return prisma.notification.update({
    where: { id: notificationId },
    data: { isRead: true, readAt: new Date() },
  });
}

/** Marks all notifications belonging to the user as read. */
export async function markAllNotificationsAsRead(userId: string) {
  const result = await prisma.notification.updateMany({
    where: { recipientUserId: userId, isRead: false },
    data: { isRead: true, readAt: new Date() },
  });

  return { count: result.count };
}

/** Backward-compatible helper for legacy mention notification endpoints/tests. */
export async function listMentionNotifications(userId: string) {
  if (prisma.commentMention?.findMany) {
    const mentions = await prisma.commentMention.findMany({
      where: {
        userId,
        comment: {
          userId: { not: userId },
          lessonId: { not: null },
          status: "APPROVED",
          deletedAt: null,
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 25,
      select: {
        id: true,
        createdAt: true,
        comment: {
          select: {
            id: true,
            content: true,
            createdAt: true,
            lesson: {
              select: {
                id: true,
                title: true,
                course: { select: { id: true, title: true } },
              },
            },
            user: { select: { id: true, name: true, username: true } },
          },
        },
      },
    });

    return mentions.map((mention) => ({
      id: mention.id,
      createdAt: mention.createdAt,
      commentId: mention.comment.id,
      comment: mention.comment.content,
      commentCreatedAt: mention.comment.createdAt,
      lesson: mention.comment.lesson,
      author: mention.comment.user,
    }));
  }

  const { items } = await listUserNotifications(userId, { type: "MENTION", limit: 25 });
  return items;
}

/** Backward-compatible helper for reply notifications. */
export async function listReplyNotifications(userId: string) {
  if (prisma.comment?.findMany) {
    const replies = await prisma.comment.findMany({
      where: {
        parent: {
          OR: [
            { userId },
            { parent: { userId } },
          ],
        },
        userId: { not: userId },
        lessonId: { not: null },
        status: "APPROVED",
        deletedAt: null,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 25,
      select: {
        id: true,
        content: true,
        createdAt: true,
        lesson: {
          select: {
            id: true,
            title: true,
            course: { select: { id: true, title: true } },
          },
        },
        user: { select: { id: true, name: true, username: true } },
        parent: {
          select: {
            id: true,
            content: true,
            parent: { select: { id: true } },
          },
        },
      },
    });

    return replies.map((reply) => ({
      id: reply.id,
      type: "REPLY" as const,
      createdAt: reply.createdAt,
      commentId: reply.id,
      comment: reply.content,
      commentCreatedAt: reply.createdAt,
      lesson: reply.lesson,
      author: reply.user,
      parentCommentId: reply.parent?.parent?.id ?? reply.parent?.id,
    }));
  }

  const { items } = await listUserNotifications(userId, { type: "REPLY", limit: 25 });
  return items;
}

/** Unified list of mention and reply notifications sorted newest first. */
export async function listAllUserNotifications(userId: string) {
  if ((prisma as any).notification?.findMany) {
    const { items } = await listUserNotifications(userId, { type: "ALL", limit: 30 });
    return items;
  }

  const [rawMentions, replies] = await Promise.all([
    listMentionNotifications(userId),
    listReplyNotifications(userId),
  ]);

  const mentions = rawMentions.map((m) => ({
    ...m,
    type: "MENTION" as const,
  }));

  const map = new Map<string, any>();
  for (const r of replies) {
    map.set(`REPLY:${r.commentId ?? r.id}`, r);
  }
  for (const m of mentions) {
    map.set(`MENTION:${m.commentId ?? m.id}`, m);
  }

  const all = Array.from(map.values());
  all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  return all.slice(0, 30);
}

let schedulerTimer: NodeJS.Timeout | null = null;

/** Starts the background notification delivery worker for retries and crash recovery. */
export function startNotificationScheduler(): void {
  // Recover stale processing jobs from any prior server crash, then flush outbox immediately
  void recoverStaleProcessingJobs()
    .then((res) => {
      if (res.recoveredCount > 0) {
        console.log(`[Notification Scheduler] Recovered ${res.recoveredCount} stale PROCESSING jobs on boot.`);
      }
      return processNotificationOutbox();
    })
    .catch((err) => {
      console.error("[Notification Scheduler] Startup outbox processing failed:", err);
    });

  // Run periodic retry and stale lease recovery check every 30 seconds
  if (!schedulerTimer) {
    schedulerTimer = setInterval(() => {
      void recoverStaleProcessingJobs()
        .then(() => processNotificationOutbox())
        .catch((err) => {
          console.error("[Notification Scheduler] Scheduled outbox processing failed:", err);
        });
    }, 30_000);
    // Allow Node.js process to exit gracefully if only this timer is pending
    schedulerTimer.unref();
  }
}

/** Stops the background notification delivery worker (used for clean test teardown and graceful shutdown). */
export function stopNotificationScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
