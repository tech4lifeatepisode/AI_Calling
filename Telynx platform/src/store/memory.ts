import type {
  Action,
  ActionStatus,
  Channel,
  Conversation,
  EmailCode,
  Message,
  Store,
  StoredFile,
} from "./types.js";

const newestFirst = <T extends { createdAt: string }>(a: T, b: T): number =>
  b.createdAt.localeCompare(a.createdAt);

/** For local testing and automated tests. Everything is lost on restart. */
export class MemoryStore implements Store {
  readonly kind = "memory" as const;
  readonly conversations = new Map<string, Conversation>();
  readonly messages: Message[] = [];
  readonly actions: Action[] = [];
  readonly codes: EmailCode[] = [];
  readonly leads: Array<{ id: string; conversationId: string | null; details: Record<string, unknown> }> = [];
  readonly files = new Map<string, StoredFile>();

  async createConversation(input: Conversation): Promise<Conversation> {
    this.conversations.set(input.id, { ...input });
    return { ...input };
  }

  async updateConversation(id: string, patch: Partial<Omit<Conversation, "id">>): Promise<void> {
    const current = this.conversations.get(id);
    if (current) this.conversations.set(id, { ...current, ...patch });
  }

  async getConversation(id: string): Promise<Conversation | null> {
    const found = this.conversations.get(id);
    return found ? { ...found } : null;
  }

  async getConversationByTelnyxId(telnyxConversationId: string): Promise<Conversation | null> {
    const found = [...this.conversations.values()].find(
      (entry) => entry.telnyxConversationId === telnyxConversationId
    );
    return found ? { ...found } : null;
  }

  async findRecentConversation(channel: Channel, endUser: string, since: string): Promise<Conversation | null> {
    const found = [...this.conversations.values()]
      .filter(
        (entry) =>
          entry.channel === channel &&
          entry.endUser === endUser &&
          entry.status !== "closed" &&
          entry.lastMessageAt >= since
      )
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))[0];
    return found ? { ...found } : null;
  }

  async listConversations(limit: number): Promise<Conversation[]> {
    return [...this.conversations.values()]
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
      .slice(0, limit);
  }

  async addMessage(message: Message): Promise<boolean> {
    if (message.externalId && this.messages.some((entry) => entry.externalId === message.externalId)) {
      return false;
    }
    this.messages.push({ ...message });
    return true;
  }

  async updateMessage(
    id: string,
    patch: Partial<Pick<Message, "status" | "externalId" | "text">>
  ): Promise<void> {
    const found = this.messages.find((entry) => entry.id === id);
    if (found) Object.assign(found, patch);
  }

  async listMessages(conversationId: string, limit = 200): Promise<Message[]> {
    return this.messages
      .filter((entry) => entry.conversationId === conversationId)
      .slice(-limit)
      .map((entry) => ({ ...entry }));
  }

  async listUnansweredConversationIds(since: string): Promise<string[]> {
    return [
      ...new Set(
        this.messages
          .filter((entry) => entry.status === "received" && entry.createdAt >= since)
          .map((entry) => entry.conversationId)
      ),
    ];
  }

  async addAction(action: Action): Promise<boolean> {
    if (action.dedupeKey && this.actions.some((entry) => entry.dedupeKey === action.dedupeKey)) return false;
    this.actions.push({ ...action });
    return true;
  }

  async updateAction(
    id: string,
    patch: Partial<Pick<Action, "status" | "result" | "payload" | "dedupeKey">>
  ): Promise<void> {
    const found = this.actions.find((entry) => entry.id === id);
    if (found) Object.assign(found, patch, { updatedAt: new Date().toISOString() });
  }

  async claimAction(id: string, from: ActionStatus, to: ActionStatus): Promise<boolean> {
    const found = this.actions.find((entry) => entry.id === id && entry.status === from);
    if (!found) return false;
    found.status = to;
    return true;
  }

  async latestAction(conversationId: string, type: string, statuses?: ActionStatus[]): Promise<Action | null> {
    const matches = this.actions.filter(
      (entry) =>
        entry.conversationId === conversationId &&
        entry.type === type &&
        (!statuses || statuses.includes(entry.status))
    );
    const found = matches.reverse().sort(newestFirst)[0];
    return found ? { ...found } : null;
  }

  async getActionByDedupeKey(dedupeKey: string): Promise<Action | null> {
    const found = this.actions.find((entry) => entry.dedupeKey === dedupeKey);
    return found ? { ...found } : null;
  }

  async listActions(conversationId: string): Promise<Action[]> {
    return this.actions.filter((entry) => entry.conversationId === conversationId);
  }

  async addEmailCode(code: EmailCode): Promise<void> {
    this.codes.push({ ...code });
  }

  async latestEmailCode(conversationId: string): Promise<EmailCode | null> {
    const found = this.codes.filter((entry) => entry.conversationId === conversationId).at(-1);
    return found ? { ...found } : null;
  }

  async countEmailCodes(filter: { conversationId?: string; email?: string }, since: string): Promise<number> {
    return this.codes.filter(
      (entry) =>
        entry.createdAt >= since &&
        (!filter.conversationId || entry.conversationId === filter.conversationId) &&
        (!filter.email || entry.email === filter.email)
    ).length;
  }

  async countEmailCodeAttempt(id: string): Promise<number> {
    const found = this.codes.find((entry) => entry.id === id);
    if (!found) return Number.MAX_SAFE_INTEGER;
    found.attempts += 1;
    return found.attempts;
  }

  async useEmailCode(id: string, usedAt: string): Promise<boolean> {
    const found = this.codes.find((entry) => entry.id === id && !entry.usedAt);
    if (!found) return false;
    found.usedAt = usedAt;
    return true;
  }

  async addLead(id: string, conversationId: string | null, details: Record<string, unknown>): Promise<void> {
    this.leads.push({ id, conversationId, details });
  }

  async addFile(file: StoredFile): Promise<void> {
    this.files.set(file.tokenHash, file);
  }

  async getFile(tokenHash: string): Promise<StoredFile | null> {
    return this.files.get(tokenHash) ?? null;
  }

  async deleteExpiredFiles(now: string): Promise<void> {
    for (const [key, file] of this.files) if (file.expiresAt < now) this.files.delete(key);
  }
}
