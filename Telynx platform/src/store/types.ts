export type Channel = "whatsapp" | "web" | "phone";
export type Language = "en" | "es";

/**
 * How we know who the guest is. Only `whatsapp_number` and `email_code` are strong enough for
 * proposals and payment links. `caller_id` can be faked, so it only helps with tours.
 */
export type IdentityMethod = "whatsapp_number" | "email_code" | "outbound_call" | "caller_id";

export interface Identity {
  method: IdentityMethod;
  verifiedAt: string;
  email: string | null;
  phone: string | null;
  firstName: string | null;
  lastName: string | null;
  /** Null when the guest is verified but not in HubSpot. */
  contactId: string | null;
}

export interface Conversation {
  id: string;
  channel: Channel;
  telnyxConversationId: string | null;
  endUser: string | null;
  language: Language | null;
  page: string | null;
  status: "active" | "handoff" | "closed";
  handoffAt: string | null;
  identity: Identity | null;
  sessionTokenHash: string | null;
  details: Record<string, unknown>;
  createdAt: string;
  lastMessageAt: string;
}

export type Card =
  | { type: "link"; label: string; url: string; text: string }
  | { type: "file"; label: string; url: string; filename: string; text: string }
  | { type: "verify_email"; text: string };

export interface Message {
  id: string;
  conversationId: string;
  /** `event` is a note from the system to the assistant. Guests never see it. */
  role: "guest" | "assistant" | "team" | "event" | "card";
  text: string;
  card: Card | null;
  externalId: string | null;
  /** `received`: guest message not answered yet. `pending`: outgoing, not delivered yet. */
  status: "received" | "pending" | "done" | "failed";
  createdAt: string;
}

export type ActionStatus =
  | "pending"
  | "running"
  | "done"
  | "simulated"
  | "blocked"
  | "failed"
  | "expired";

export interface Action {
  id: string;
  conversationId: string | null;
  type: string;
  status: ActionStatus;
  actor: string;
  dedupeKey: string | null;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailCode {
  id: string;
  conversationId: string;
  email: string;
  codeHash: string;
  attempts: number;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface StoredFile {
  tokenHash: string;
  conversationId: string | null;
  filename: string;
  contentType: string;
  contentBase64: string;
  expiresAt: string;
}

export interface Store {
  readonly kind: "memory" | "supabase";

  createConversation(input: Conversation): Promise<Conversation>;
  updateConversation(id: string, patch: Partial<Omit<Conversation, "id">>): Promise<void>;
  getConversation(id: string): Promise<Conversation | null>;
  getConversationByTelnyxId(telnyxConversationId: string): Promise<Conversation | null>;
  findRecentConversation(channel: Channel, endUser: string, since: string): Promise<Conversation | null>;
  listConversations(limit: number): Promise<Conversation[]>;

  /** Returns false when a message with the same externalId is already stored. */
  addMessage(message: Message): Promise<boolean>;
  updateMessage(id: string, patch: Partial<Pick<Message, "status" | "externalId" | "text">>): Promise<void>;
  listMessages(conversationId: string, limit?: number): Promise<Message[]>;
  /** Conversations with guest messages still waiting for an answer. */
  listUnansweredConversationIds(since: string): Promise<string[]>;

  /** Returns false when an action with the same dedupeKey already exists. */
  addAction(action: Action): Promise<boolean>;
  updateAction(id: string, patch: Partial<Pick<Action, "status" | "result" | "payload" | "dedupeKey">>): Promise<void>;
  /** Moves an action from one status to another. False when another request got there first. */
  claimAction(id: string, from: ActionStatus, to: ActionStatus): Promise<boolean>;
  latestAction(conversationId: string, type: string, statuses?: ActionStatus[]): Promise<Action | null>;
  getActionByDedupeKey(dedupeKey: string): Promise<Action | null>;
  listActions(conversationId: string): Promise<Action[]>;

  addEmailCode(code: EmailCode): Promise<void>;
  latestEmailCode(conversationId: string): Promise<EmailCode | null>;
  countEmailCodes(filter: { conversationId?: string; email?: string }, since: string): Promise<number>;
  /** Adds one attempt and returns the new total. */
  countEmailCodeAttempt(id: string): Promise<number>;
  /** False when the code was already used. */
  useEmailCode(id: string, usedAt: string): Promise<boolean>;

  addLead(id: string, conversationId: string | null, details: Record<string, unknown>): Promise<void>;

  addFile(file: StoredFile): Promise<void>;
  getFile(tokenHash: string): Promise<StoredFile | null>;
  deleteExpiredFiles(now: string): Promise<void>;
}
