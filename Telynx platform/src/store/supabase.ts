import { createClient, type SupabaseClient } from "@supabase/supabase-js";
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

const UNIQUE_VIOLATION = "23505";

type Row = Record<string, unknown>;

const toSnake = (key: string): string => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const toCamel = (key: string): string =>
  key.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());

/** Column names only. JSON column contents are left as they are. */
export function toRow(value: object): Row {
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [toSnake(key), entry])
  );
}

function isoTime(key: string, value: unknown): unknown {
  // Postgres returns +00:00 offsets; the code compares ISO strings ending in Z.
  return key.endsWith("_at") && typeof value === "string" ? new Date(value).toISOString() : value;
}

export function fromRow<T>(row: Row): T {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [toCamel(key), isoTime(key, value)])) as T;
}

interface DbResult {
  data: unknown;
  error: { message: string; code?: string } | null;
}

export class SupabaseStore implements Store {
  readonly kind = "supabase" as const;
  private readonly db: SupabaseClient;

  constructor(url: string, serviceRoleKey: string) {
    this.db = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  private check(result: DbResult, label: string): unknown {
    if (result.error) throw new Error(`Supabase ${label} failed: ${result.error.message}`);
    return result.data;
  }

  private one<T>(result: DbResult, label: string): T | null {
    const data = this.check(result, label);
    const row = Array.isArray(data) ? data[0] : data;
    return row ? fromRow<T>(row as Row) : null;
  }

  private many<T>(result: DbResult, label: string): T[] {
    return ((this.check(result, label) as Row[] | null) ?? []).map((row) => fromRow<T>(row));
  }

  private async insertUnique(table: string, value: object): Promise<boolean> {
    const { error } = await this.db.from(table).insert(toRow(value));
    if (!error) return true;
    if (error.code === UNIQUE_VIOLATION) return false;
    throw new Error(`Supabase insert into ${table} failed: ${error.message}`);
  }

  async createConversation(input: Conversation): Promise<Conversation> {
    this.check(await this.db.from("telnyx_conversations").insert(toRow(input)), "create conversation");
    return input;
  }

  async updateConversation(id: string, patch: Partial<Omit<Conversation, "id">>): Promise<void> {
    this.check(
      await this.db.from("telnyx_conversations").update(toRow(patch)).eq("id", id),
      "update conversation"
    );
  }

  async getConversation(id: string): Promise<Conversation | null> {
    return this.one(
      await this.db.from("telnyx_conversations").select("*").eq("id", id).limit(1),
      "get conversation"
    );
  }

  async getConversationByTelnyxId(telnyxConversationId: string): Promise<Conversation | null> {
    return this.one(
      await this.db
        .from("telnyx_conversations")
        .select("*")
        .eq("telnyx_conversation_id", telnyxConversationId)
        .limit(1),
      "get conversation by Telnyx id"
    );
  }

  async findRecentConversation(channel: Channel, endUser: string, since: string): Promise<Conversation | null> {
    return this.one(
      await this.db
        .from("telnyx_conversations")
        .select("*")
        .eq("channel", channel)
        .eq("end_user", endUser)
        .neq("status", "closed")
        .gte("last_message_at", since)
        .order("last_message_at", { ascending: false })
        .limit(1),
      "find conversation"
    );
  }

  async listConversations(limit: number): Promise<Conversation[]> {
    return this.many(
      await this.db
        .from("telnyx_conversations")
        .select("*")
        .order("last_message_at", { ascending: false })
        .limit(limit),
      "list conversations"
    );
  }

  addMessage(message: Message): Promise<boolean> {
    return this.insertUnique("telnyx_messages", message);
  }

  async updateMessage(
    id: string,
    patch: Partial<Pick<Message, "status" | "externalId" | "text">>
  ): Promise<void> {
    this.check(await this.db.from("telnyx_messages").update(toRow(patch)).eq("id", id), "update message");
  }

  async listMessages(conversationId: string, limit = 200): Promise<Message[]> {
    const newest = this.many<Message>(
      await this.db
        .from("telnyx_messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(limit),
      "list messages"
    );
    return newest.reverse();
  }

  async listUnansweredConversationIds(since: string): Promise<string[]> {
    const rows = this.check(
      await this.db
        .from("telnyx_messages")
        .select("conversation_id")
        .eq("status", "received")
        .gte("created_at", since)
        .limit(500),
      "list unanswered"
    ) as Array<{ conversation_id: string }> | null;
    return [...new Set((rows ?? []).map((row) => row.conversation_id))];
  }

  addAction(action: Action): Promise<boolean> {
    return this.insertUnique("telnyx_actions", action);
  }

  async updateAction(
    id: string,
    patch: Partial<Pick<Action, "status" | "result" | "payload" | "dedupeKey">>
  ): Promise<void> {
    this.check(
      await this.db
        .from("telnyx_actions")
        .update({ ...toRow(patch), updated_at: new Date().toISOString() })
        .eq("id", id),
      "update action"
    );
  }

  async claimAction(id: string, from: ActionStatus, to: ActionStatus): Promise<boolean> {
    const rows = this.check(
      await this.db
        .from("telnyx_actions")
        .update({ status: to, updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", from)
        .select("id"),
      "claim action"
    ) as unknown[] | null;
    return (rows ?? []).length === 1;
  }

  async latestAction(conversationId: string, type: string, statuses?: ActionStatus[]): Promise<Action | null> {
    let query = this.db
      .from("telnyx_actions")
      .select("*")
      .eq("conversation_id", conversationId)
      .eq("type", type);
    if (statuses) query = query.in("status", statuses);
    return this.one(await query.order("created_at", { ascending: false }).limit(1), "latest action");
  }

  async getActionByDedupeKey(dedupeKey: string): Promise<Action | null> {
    return this.one(
      await this.db.from("telnyx_actions").select("*").eq("dedupe_key", dedupeKey).limit(1),
      "get action"
    );
  }

  async listActions(conversationId: string): Promise<Action[]> {
    return this.many(
      await this.db
        .from("telnyx_actions")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: true })
        .limit(500),
      "list actions"
    );
  }

  async addEmailCode(code: EmailCode): Promise<void> {
    this.check(await this.db.from("telnyx_email_codes").insert(toRow(code)), "add email code");
  }

  async latestEmailCode(conversationId: string): Promise<EmailCode | null> {
    return this.one(
      await this.db
        .from("telnyx_email_codes")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(1),
      "latest email code"
    );
  }

  async countEmailCodes(filter: { conversationId?: string; email?: string }, since: string): Promise<number> {
    let query = this.db
      .from("telnyx_email_codes")
      .select("id", { count: "exact", head: true })
      .gte("created_at", since);
    if (filter.conversationId) query = query.eq("conversation_id", filter.conversationId);
    if (filter.email) query = query.eq("email", filter.email);
    const { count, error } = await query;
    if (error) throw new Error(`Supabase count email codes failed: ${error.message}`);
    return count ?? 0;
  }

  async countEmailCodeAttempt(id: string): Promise<number> {
    const attempts = this.check(
      await this.db.rpc("telnyx_count_code_attempt", { code_id: id }),
      "count code attempt"
    );
    return typeof attempts === "number" ? attempts : Number.MAX_SAFE_INTEGER;
  }

  async useEmailCode(id: string, usedAt: string): Promise<boolean> {
    const rows = this.check(
      await this.db
        .from("telnyx_email_codes")
        .update({ used_at: usedAt })
        .eq("id", id)
        .is("used_at", null)
        .select("id"),
      "use email code"
    ) as unknown[] | null;
    return (rows ?? []).length === 1;
  }

  async addLead(id: string, conversationId: string | null, details: Record<string, unknown>): Promise<void> {
    this.check(
      await this.db.from("telnyx_leads").insert({ id, conversation_id: conversationId, details }),
      "add lead"
    );
  }

  async addFile(file: StoredFile): Promise<void> {
    this.check(await this.db.from("telnyx_files").insert(toRow(file)), "add file");
  }

  async getFile(tokenHash: string): Promise<StoredFile | null> {
    return this.one(
      await this.db.from("telnyx_files").select("*").eq("token_hash", tokenHash).limit(1),
      "get file"
    );
  }

  async deleteExpiredFiles(now: string): Promise<void> {
    this.check(await this.db.from("telnyx_files").delete().lt("expires_at", now), "delete expired files");
  }
}
