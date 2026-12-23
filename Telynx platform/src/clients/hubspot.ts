import type { Env } from "../config/env.js";
import { requestJson, type FetchLike } from "../lib/http.js";
import { samePhone, toE164 } from "../lib/phone.js";

const PHONE_PROPERTIES = ["phone", "mobilephone", "hs_whatsapp_phone_number"];
const CONTACT_PROPERTIES = ["firstname", "lastname", "email", ...PHONE_PROPERTIES];

export interface HubSpotContact {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
}

export interface HubSpotDeal {
  id: string;
  name: string;
}

export type Lookup<T> = { status: "found"; value: T } | { status: "none" | "multiple" | "error" };

interface CrmObject {
  id: string;
  properties?: Record<string, string | null | undefined>;
}

export interface HubSpotClient {
  readonly configured: boolean;
  findContactByPhone(phone: string): Promise<Lookup<HubSpotContact>>;
  findContactByEmail(email: string): Promise<Lookup<HubSpotContact>>;
  /** The one open deal this contact has in the Carabanchel pipeline. */
  findOpenDeal(contactId: string): Promise<Lookup<HubSpotDeal>>;
  getContactForDeal(dealId: string): Promise<Lookup<HubSpotContact>>;
  createContact(input: { email: string; firstName: string; lastName?: string; phone?: string }): Promise<string | null>;
}

function toContact(object: CrmObject): HubSpotContact {
  const props = object.properties ?? {};
  return {
    id: String(object.id),
    email: props.email?.trim().toLowerCase() || null,
    firstName: props.firstname?.trim() || null,
    lastName: props.lastname?.trim() || null,
    phone: PHONE_PROPERTIES.map((name) => toE164(props[name])).find(Boolean) ?? null,
  };
}

function single(contacts: CrmObject[]): Lookup<HubSpotContact> {
  const unique = [...new Map(contacts.map((contact) => [String(contact.id), contact])).values()];
  if (unique.length === 0) return { status: "none" };
  if (unique.length > 1) return { status: "multiple" };
  return { status: "found", value: toContact(unique[0]) };
}

export function createHubSpotClient(env: Env, fetchImpl: FetchLike): HubSpotClient {
  const configured = Boolean(env.HUBSPOT_ACCESS_TOKEN);
  const call = <T>(method: string, path: string, body?: unknown) =>
    requestJson<T>(fetchImpl, {
      service: "HubSpot",
      url: `${env.HUBSPOT_API_BASE}${path}`,
      method,
      headers: { Authorization: `Bearer ${env.HUBSPOT_ACCESS_TOKEN ?? ""}` },
      body,
      timeoutMs: 10_000,
    });

  let pipeline: { id: string; closedStages: Set<string> } | null = null;

  async function loadPipeline(): Promise<typeof pipeline> {
    if (pipeline) return pipeline;
    const result = await call<{
      results?: Array<{ id: string; label: string; stages?: Array<{ id: string; metadata?: { isClosed?: string } }> }>;
    }>("GET", "/crm/v3/pipelines/deals");
    const wanted = env.HUBSPOT_PIPELINE_LABEL.toLowerCase();
    const found = result.data?.results?.find((entry) => entry.label.trim().toLowerCase() === wanted);
    if (!found) return null;
    pipeline = {
      id: found.id,
      closedStages: new Set(
        (found.stages ?? []).filter((stage) => stage.metadata?.isClosed === "true").map((stage) => stage.id)
      ),
    };
    return pipeline;
  }

  async function searchContacts(filterGroups: unknown[]): Promise<CrmObject[] | null> {
    const result = await call<{ results?: CrmObject[] }>("POST", "/crm/v3/objects/contacts/search", {
      filterGroups,
      properties: CONTACT_PROPERTIES,
      limit: 20,
    });
    return result.ok ? (result.data?.results ?? []) : null;
  }

  async function associatedIds(path: string): Promise<string[] | null> {
    const result = await call<{ results?: Array<{ toObjectId?: number | string }> }>("GET", path);
    if (!result.ok) return null;
    return [...new Set((result.data?.results ?? []).map((entry) => String(entry.toObjectId ?? "")).filter(Boolean))];
  }

  return {
    configured,

    async findContactByPhone(phone) {
      const e164 = toE164(phone);
      if (!configured || !e164) return { status: configured ? "none" : "error" };
      const digits = e164.slice(1);
      const national = e164.startsWith("+34") ? [e164.slice(3)] : [];
      const contacts = await searchContacts([
        {
          filters: [
            { propertyName: "hs_searchable_calculated_phone_number", operator: "IN", values: [digits, ...national] },
          ],
        },
        {
          filters: [
            { propertyName: "hs_searchable_calculated_mobile_number", operator: "IN", values: [digits, ...national] },
          ],
        },
        { filters: [{ propertyName: "phone", operator: "IN", values: [e164, digits, ...national] }] },
        { filters: [{ propertyName: "mobilephone", operator: "IN", values: [e164, digits, ...national] }] },
      ]);
      if (!contacts) return { status: "error" };
      // The search is broad, so every result is checked again against the full number.
      return single(
        contacts.filter((contact) => PHONE_PROPERTIES.some((name) => samePhone(e164, contact.properties?.[name])))
      );
    },

    async findContactByEmail(email) {
      if (!configured) return { status: "error" };
      const wanted = email.trim().toLowerCase();
      const contacts = await searchContacts([
        { filters: [{ propertyName: "email", operator: "EQ", value: wanted }] },
      ]);
      if (!contacts) return { status: "error" };
      // HubSpot also matches secondary addresses. Links go to the primary one, so only that counts.
      return single(contacts.filter((contact) => contact.properties?.email?.trim().toLowerCase() === wanted));
    },

    async findOpenDeal(contactId) {
      if (!configured) return { status: "error" };
      const [target, dealIds] = await Promise.all([
        loadPipeline(),
        associatedIds(`/crm/v4/objects/contacts/${encodeURIComponent(contactId)}/associations/deals?limit=100`),
      ]);
      if (!target || !dealIds) return { status: "error" };
      if (dealIds.length === 0) return { status: "none" };

      const batch = await call<{ results?: CrmObject[] }>("POST", "/crm/v3/objects/deals/batch/read", {
        properties: ["dealname", "pipeline", "dealstage"],
        inputs: dealIds.map((id) => ({ id })),
      });
      if (!batch.ok) return { status: "error" };
      const open = (batch.data?.results ?? []).filter(
        (deal) =>
          deal.properties?.pipeline === target.id && !target.closedStages.has(deal.properties?.dealstage ?? "")
      );
      if (open.length === 0) return { status: "none" };
      if (open.length > 1) return { status: "multiple" };
      return { status: "found", value: { id: String(open[0].id), name: open[0].properties?.dealname ?? "" } };
    },

    async getContactForDeal(dealId) {
      if (!configured) return { status: "error" };
      const ids = await associatedIds(
        `/crm/v4/objects/deals/${encodeURIComponent(dealId)}/associations/contacts?limit=20`
      );
      if (!ids) return { status: "error" };
      if (ids.length === 0) return { status: "none" };
      if (ids.length > 1) return { status: "multiple" };
      const contact = await call<CrmObject>(
        "GET",
        `/crm/v3/objects/contacts/${encodeURIComponent(ids[0])}?properties=${CONTACT_PROPERTIES.join(",")}`
      );
      return contact.ok && contact.data
        ? { status: "found", value: toContact(contact.data) }
        : { status: "error" };
    },

    async createContact(input) {
      if (!configured) return null;
      const result = await call<{ id: string }>("POST", "/crm/v3/objects/contacts", {
        properties: {
          email: input.email,
          firstname: input.firstName,
          ...(input.lastName ? { lastname: input.lastName } : {}),
          ...(input.phone ? { phone: input.phone } : {}),
        },
      });
      return result.ok && result.data ? String(result.data.id) : null;
    },
  };
}
