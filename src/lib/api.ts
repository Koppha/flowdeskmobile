import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Device from "expo-device";
import { clearRefreshToken, clearSession, getRefreshToken, getToken, setRefreshToken, setToken } from "./secure-storage";
import { isTokenExpired } from "./jwt";
import type { AssistantChartData } from "./assistant";

// extra.apiUrl comes from app.config.ts: UAT unless the build ran with
// APP_ENV=prod. Both go through the external proxy, so the app works off the
// Econet network too (the proxy only forwards paths under /etl/).
export const API = (Constants.expoConfig?.extra?.apiUrl as string) || "https://dt-externalproxy-1.etl.co.ls/etl/flowdesk/uat";

function formatApiError(json: any, fallback: string) {
  const message = typeof json?.error === "string" ? json.error : fallback;
  const fieldErrors = json?.details?.fieldErrors;
  if (fieldErrors && typeof fieldErrors === "object") {
    const details = Object.entries(fieldErrors)
      .flatMap(([field, errors]) => (Array.isArray(errors) ? errors.map((e) => `${field}: ${e}`) : []))
      .join("; ");
    if (details) return `${message}: ${details}`;
  }
  return message;
}

// AuthProvider registers this so a 401 (expired/revoked session) signs the
// user out and sends them to Login, instead of only deleting the token and
// leaving the open screens firing tokenless requests.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

// Mirrors frontend/src/api.ts's req() exactly - same base URL pattern,
// same bearer-token header, same error shape - so the mobile app talks to
// the identical backend-v2 endpoints the web app already uses, no new API
// surface (see the FlowDesk Mobile write-up's "How it fits" section).
/** Who's calling (no session) - also what a session renewal sends. */
function deviceHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  // Lets the backend tell a mobile login apart from a web login for the
  // admin Analytics tab - see auth.routes.ts's trackMobileLoginIfNeeded().
  headers["X-Flowdesk-Client"] = "mobile";
  // Which app version / platform made the call - Analytics shows who is on
  // which release.
  headers["X-Flowdesk-App-Version"] = Constants.expoConfig?.version ?? "";
  headers["X-Flowdesk-Platform"] = Platform.OS;
  // This build handles two-step sign-in (older builds are told to update instead).
  headers["X-Flowdesk-Mfa"] = "1";
  // The phone, for the admin Analytics "devices in use" (backend mobileAppUsage.ts).
  if (Device.modelName) headers["X-Flowdesk-Device-Model"] = Device.modelName;
  if (Device.brand || Device.manufacturer) headers["X-Flowdesk-Device-Brand"] = (Device.brand || Device.manufacturer) as string;
  if (Device.osVersion) headers["X-Flowdesk-OS-Version"] = Device.osVersion;
  // This build keeps a refresh key, so sign-ins return one (stays signed in).
  headers["X-Flowdesk-Refresh"] = "1";
  return headers;
}

// ── Staying signed in ───────────────────────────────────────────────────────
// The session token lasts 12 hours; the refresh key buys a new one
// (POST /auth/refresh) and is replaced each time. One renewal at a time: two
// screens asking at once share it, since a key works only once.
let renewing: Promise<string | "ended" | null> | null = null;

/**
 * A fresh session from the stored refresh key. Returns the new token,
 * "ended" when the server refuses it (sign in again), or null when it
 * couldn't be asked (offline) or there's no key.
 */
export function renewSession(): Promise<string | "ended" | null> {
  renewing ??= (async () => {
    const key = await getRefreshToken();
    if (!key) return null;
    try {
      const res = await fetch(`${API}/auth/refresh`, {
        method: "POST",
        headers: { ...deviceHeaders(), Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: key })
      });
      if (res.status === 401) {
        await clearRefreshToken();
        return "ended";
      }
      if (!res.ok) return null;
      const json = await res.json();
      if (typeof json?.token !== "string") return null;
      await setToken(json.token);
      if (typeof json.refresh_token === "string") await setRefreshToken(json.refresh_token);
      sessionRenewed?.(json.token);
      return json.token as string;
    } catch {
      return null;
    }
  })().finally(() => {
    renewing = null;
  });
  return renewing;
}

// AuthProvider follows renewals (the token carries the name and role).
let sessionRenewed: ((token: string) => void) | null = null;
export function setSessionRenewedHandler(handler: ((token: string) => void) | null) {
  sessionRenewed = handler;
}

/** The session token, renewed first if it has run out. The old one if it can't be renewed - the server then says 401. */
export async function freshToken(): Promise<string | null> {
  const token = await getToken();
  if (!token || !isTokenExpired(token)) return token;
  const renewed = await renewSession();
  return typeof renewed === "string" ? renewed : token;
}

/** Log out: the server forgets this phone's refresh key, then everything is wiped here. */
export async function endSession() {
  const key = await getRefreshToken();
  if (key) {
    // Best effort - logging out never waits on the network.
    fetch(`${API}/auth/refresh/end`, {
      method: "POST",
      headers: { ...deviceHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: key })
    }).catch(() => {});
  }
  await clearSession();
}

/** The headers every call to the backend carries (also used by the AI Assistant's streaming chat). */
export async function clientHeaders(): Promise<Record<string, string>> {
  const headers = deviceHeaders();
  const token = await freshToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** A 401 on a signed-in call: the session is gone - sign out and go to Login. */
export async function handleUnauthorized() {
  await clearSession();
  onUnauthorized?.();
}

// Sign-in calls: a 401 there is wrong details, never an ended session.
const SIGN_IN_PATHS = /^\/auth\/(login|mfa\/|refresh)/;

async function req(path: string, options: RequestInit = {}, retried = false): Promise<any> {
  const base = await clientHeaders();
  const token = base.Authorization;
  const headers: any = { Accept: "application/json", ...(options.headers || {}), ...base };
  // Multipart uploads (receipts) must let fetch set its own boundary header.
  if (!(options.body instanceof FormData)) headers["Content-Type"] = "application/json";

  const res = await fetch(`${API}${path}`, { ...options, headers });
  const json = await res.json().catch(() => ({}));
  // A sign-in (password or two-step) hands over the phone's refresh key.
  if (res.ok && typeof json?.refresh_token === "string") await setRefreshToken(json.refresh_token);

  // Only for authenticated calls - a 401 from /auth/login is just wrong
  // credentials and must surface as an error on the Login screen. Otherwise
  // the session may just have run out: renew it once and try again.
  if (res.status === 401 && token && !SIGN_IN_PATHS.test(path)) {
    const renewed = retried ? "ended" : await renewSession();
    if (typeof renewed === "string") return req(path, options, true);
    // Offline renewal: the error shows, the phone stays signed in.
    if (renewed === "ended" || !(await getRefreshToken())) await handleUnauthorized();
  }
  if (!res.ok) {
    const error = new Error(formatApiError(json, res.statusText)) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  return json;
}

/** /auth/login with two-step sign-in on: a code (or recovery code) is needed, or the authenticator must be set up first. */
export type MfaStep = { mfa: "required" | "setup"; challenge: string; phoneApproval?: boolean };
export type MfaStatus = { enabled: boolean; enabledAt: string | null; required: boolean; recoveryCodesLeft: number; phoneApproval: boolean };
export type MfaPending = { id: string; client: string; ip: string | null; user_agent: string | null; created_at: string; expires_at: string };

export type AdvanceInboxItem = {
  doc_type: "ADVANCE";
  id: string;
  status: string;
  requested_total: number;
  approved_total: number;
  purpose: string | null;
  requester_name: string;
  advance_type?: string;
  currency?: string | null;
  current_step_position_name?: string | null;
  current_step_actionable_by_me?: boolean;
};

export type ClaimInboxItem = {
  doc_type: "CLAIM";
  id: string;
  status: string;
  claim_total: number;
  advance_amount: number;
  balance_amount: number;
  claimant_name: string;
  currency?: string | null;
  current_step_position_name?: string | null;
  current_step_actionable_by_me?: boolean;
};

export type CustomRequestInboxItem = {
  doc_type: "CUSTOM_REQUEST";
  id: string;
  status: string;
  request_type_name: string;
  request_type_code?: string;
  requester_name?: string;
  current_step_position_name?: string | null;
  current_step_actionable_by_me?: boolean;
  /** I'm an assignee (e.g. Change Assignee) who still has to confirm, before the approvers. */
  is_assignee_task?: boolean;
};

// A routed document waiting for my signature (signatures module).
export type SignableDocumentInboxItem = {
  doc_type: "SIGNABLE_DOCUMENT";
  id: string;
  status: string;
  title: string;
  created_by_name: string | null;
  current_step_position_name?: string | null;
  current_step_actionable_by_me?: boolean;
};

// A maintenance request where I have the next move (maintenance module).
export type MaintenanceInboxItem = {
  doc_type: "MAINTENANCE_REQUEST";
  id: string;
  status: string;
  status_label?: string;
  request_no: string;
  site_name: string;
  location: string;
  category: string;
  priority: string;
  requester_name: string;
  task_label: string;
  current_step_position_name?: string | null;
  current_step_actionable_by_me?: boolean;
};

// A Help & Support chat that needs me: a staff member waiting on the support
// team (as_agent), or support's reply I haven't read yet.
export type SupportChatInboxItem = {
  doc_type: "SUPPORT_CHAT";
  id: string;
  status: string;
  status_label: string;
  task_label: string;
  requester_name: string;
  preview: string | null;
  as_agent: boolean;
  current_step_position_name?: string | null;
  current_step_actionable_by_me?: boolean;
};

export type InboxItem = (AdvanceInboxItem | ClaimInboxItem | CustomRequestInboxItem | SignableDocumentInboxItem | MaintenanceInboxItem | SupportChatInboxItem) & {
  submitted_at?: string | null;
  created_at?: string | null;
};

export type AssistantModelPick = { service: string; model: string };
// GET /ai/assistant/reminders (backend ai/clearance-reminders.ts).
export type ClearanceDue = {
  advance_id: string;
  reference: string;
  type: string;
  amount: number;
  currency: string;
  due_on: string;
  due_on_text: string;
  due_text: string;
  days_left: number;
  overdue: boolean;
  draft_clearance_id: string | null;
};

export type AssistantStatus = {
  configured: boolean;
  enabled?: boolean;
  daily_limit: number;
  used_today: number;
  // Picking your own model (Settings > AI Assistant allows it): the list and my pick.
  user_choice?: boolean;
  models?: (AssistantModelPick & { label: string })[];
  my_model?: AssistantModelPick | null;
};

export const api = {
  /** A session, or the two-step sign-in still to do (MfaStep). */
  login: (email: string, password: string) =>
    req("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }) as Promise<{ token: string; mfa?: undefined } | MfaStep>,

  // Two-step sign-in (backend lib/mfa.ts, components/Mfa.tsx).
  mfaVerify: (challenge: string, code: string) =>
    req("/auth/mfa/verify", { method: "POST", body: JSON.stringify({ challenge, code }) }) as Promise<{ token: string; usedRecoveryCode?: boolean }>,
  mfaSetupStart: (challenge?: string) =>
    req("/auth/mfa/setup/start", { method: "POST", body: JSON.stringify(challenge ? { challenge } : {}) }) as Promise<{ secret: string; otpauthUrl: string }>,
  mfaSetupConfirm: (code: string, challenge?: string) =>
    req("/auth/mfa/setup/confirm", { method: "POST", body: JSON.stringify(challenge ? { code, challenge } : { code }) }) as Promise<{ recoveryCodes: string[]; token?: string }>,
  mfaStatus: () => req("/auth/mfa/status") as Promise<MfaStatus>,
  mfaRecoveryCodes: (code: string) => req("/auth/mfa/recovery-codes", { method: "POST", body: JSON.stringify({ code }) }) as Promise<{ recoveryCodes: string[] }>,
  mfaDisable: (code: string) => req("/auth/mfa/disable", { method: "POST", body: JSON.stringify({ code }) }),
  /** Portal sign-ins waiting for this phone's approval. */
  mfaPending: () => req("/auth/mfa/pending") as Promise<{ items: MfaPending[] }>,
  mfaDecide: (id: string, approve: boolean) => req(`/auth/mfa/approvals/${id}`, { method: "POST", body: JSON.stringify({ approve }) }),

  inbox: () => req("/inbox") as Promise<{ items: InboxItem[] }>,

  myAdvances: () => req("/advances?mine=true"),
  myClearances: () => req("/claims?mine=true"),
  advanceDetail: (id: string) => req(`/advances/${id}`),
  advanceHistory: (id: string) => req(`/advances/${id}/history`),
  claimDetail: (id: string) => req(`/claims/${id}`),

  approveAdvance: (id: string, approved_total: number, comments?: string) =>
    req(`/advances/${id}/approve`, { method: "POST", body: JSON.stringify({ approved_total, comments }) }),
  rejectAdvance: (id: string, comments: string) =>
    req(`/advances/${id}/reject`, { method: "POST", body: JSON.stringify({ comments }) }),

  approveClaim: (id: string, comments?: string) =>
    req(`/claims/${id}/approve`, { method: "POST", body: JSON.stringify({ comments }) }),
  rejectClaim: (id: string, comments: string) =>
    req(`/claims/${id}/reject`, { method: "POST", body: JSON.stringify({ comments }) }),

  // Profile > Notifications - honoured by the backend's email and push senders.
  notificationPrefs: () => req("/auth/me/notifications") as Promise<{ email: boolean; push: boolean }>,
  setNotificationPrefs: (prefs: { email?: boolean; push?: boolean }) =>
    req("/auth/me/notifications", { method: "PUT", body: JSON.stringify(prefs) }) as Promise<{ email: boolean; push: boolean }>,

  registerPushToken: (expoPushToken: string) =>
    req("/auth/push-token", { method: "POST", body: JSON.stringify({ expoPushToken }) }),
  /** Signing out: this phone stops getting the account's pushes. */
  unregisterPushToken: (expoPushToken: string) =>
    req("/auth/push-token", { method: "DELETE", body: JSON.stringify({ expoPushToken }) }),

  /** The newest app release on the portal (in-app update check). */
  latestBuild: () =>
    req("/mobile-app/latest?platform=ANDROID") as Promise<{ build: { version: string; sizeBytes: number | null; uploadedAt: string } | null }>,
  /** A two-minute token for downloading the release (GET /mobile-app/download?token=). */
  downloadToken: () => req("/mobile-app/download-token") as Promise<{ token: string }>,

  /** Profile > Leave feedback: a message in my Help & support chat, so the admins see it and can reply. */
  sendFeedback: (body: string) =>
    req("/mobile-app/support/me/messages", { method: "POST", body: JSON.stringify({ body }) }),

  // --- Staff Chat (backend-v2 modules/chat, same endpoints as the portal's
  // Chat page). Every /chat call answers 404 while an admin has Chat
  // switched off (Process > Built-in Processes).
  chatConversations: () => req("/chat/conversations") as Promise<ChatConversation[]>,
  chatUnread: () => req("/chat/unread") as Promise<{ total: number }>,
  chatOpenDirect: (userId: string) =>
    req("/chat/direct", { method: "POST", body: JSON.stringify({ userId }) }) as Promise<ChatConversation>,
  chatCreateGroup: (title: string, memberIds: string[]) =>
    req("/chat/groups", { method: "POST", body: JSON.stringify({ title, memberIds }) }) as Promise<ChatConversation>,
  chatRename: (id: string, title: string) => req(`/chat/conversations/${id}`, { method: "PUT", body: JSON.stringify({ title }) }),
  chatAddMembers: (id: string, userIds: string[]) =>
    req(`/chat/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds }) }) as Promise<ChatConversation>,
  chatRemoveMember: (id: string, userId: string) => req(`/chat/conversations/${id}/members/${userId}`, { method: "DELETE" }),
  chatMute: (id: string, muted: boolean) => req(`/chat/conversations/${id}/mute`, { method: "PUT", body: JSON.stringify({ muted }) }),
  chatMessages: (id: string, opts: { after?: string; before?: string; limit?: number } = {}) => {
    const q = Object.entries(opts)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join("&");
    return req(`/chat/conversations/${id}/messages${q ? `?${q}` : ""}`) as Promise<{
      messages: ChatMessage[];
      reads: { user_id: string; last_read_at: string }[];
    }>;
  },
  chatSend: (id: string, body: string, files: ChatUpload[]) => {
    const form = new FormData();
    form.append("body", body);
    // React Native's FormData takes a { uri, name, type } file descriptor.
    for (const f of files) form.append("files", { uri: f.uri, name: f.name, type: f.type } as unknown as Blob);
    return req(`/chat/conversations/${id}/messages`, { method: "POST", body: form }) as Promise<ChatMessage>;
  },
  chatMarkRead: (id: string) => req(`/chat/conversations/${id}/read`, { method: "POST", body: JSON.stringify({}) }),
  chatDeleteMessage: (messageId: string) => req(`/chat/messages/${messageId}`, { method: "DELETE" }),
  /** Toggle my reaction (one of CHAT_REACTIONS); returns the message with its reactions. */
  chatReact: (messageId: string, emoji: string) =>
    req(`/chat/messages/${messageId}/reactions`, { method: "POST", body: JSON.stringify({ emoji }) }) as Promise<ChatMessage>,
  /** Everyone in the company (active users) - the portal's chat people picker. */
  companyDirectory: () => req("/auth/request-directory?scope=company") as Promise<(DirectoryUser & { title?: string | null })[]>,

  /** Admin Analytics: the app was opened/unlocked. Fire-and-forget - never blocks or errors the app. */
  trackOpen: () => {
    req("/mobile-app/events", { method: "POST", body: JSON.stringify({ type: "OPEN" }) }).catch(() => {});
  },

  mobileConfig: () =>
    req("/admin/mobile-config") as Promise<{
      modules: Partial<Record<ModuleKey, boolean>>;
      tabs: { key: "home" | "inbox" | "profile"; enabled: boolean }[];
      webTiles?: WebTile[];
    }>,

  // --- Creating advances & clearances (same endpoints and payloads as the
  // web app's ADVANCE / CLEARANCE pages; see advances.routes.ts and
  // claims.routes.ts in backend-v2).
  me: () => req("/auth/me") as Promise<Profile>,
  /** Set my profile picture (the backend crops it square and resizes it). */
  setAvatar: (photo: { uri: string; name: string; type: string }) => {
    const form = new FormData();
    form.append("photo", photo as unknown as Blob);
    return req("/avatars/me", { method: "PUT", body: form }) as Promise<{ avatar_v: number }>;
  },
  removeAvatar: () => req("/avatars/me", { method: "DELETE" }) as Promise<{ avatar_v: null }>,
  moduleFlags: () => req("/request-types/module-flags") as Promise<ModuleFlags>,
  travelTypes: () => req("/travel/types") as Promise<TravelType[]>,
  airports: (q: string) => req(`/travel/airports?q=${encodeURIComponent(q)}`) as Promise<Airport[]>,
  requestDirectory: () => req("/auth/request-directory") as Promise<DirectoryUser[]>,
  myPaPrincipals: () => req("/pa-assignments/my-principals") as Promise<DirectoryUser[]>,
  externalPayees: () => req("/advances/external-payees") as Promise<ExternalPayee[]>,
  createExternalPayee: (data: { full_name: string; category?: string; organisation?: string; phone?: string }) =>
    req("/advances/external-payees", { method: "POST", body: JSON.stringify(data) }) as Promise<{ id: string }>,
  resolveWorkflow: (params: Record<string, string | undefined>) => {
    const qs = Object.entries(params)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
      .join("&");
    return req(`/workflows/resolve?${qs}`) as Promise<{ chain?: WorkflowStep[] }>;
  },

  createAdvance: (data: Record<string, unknown>) =>
    req("/advances", { method: "POST", body: JSON.stringify(data) }) as Promise<{ id: string }>,
  updateAdvance: (id: string, data: Record<string, unknown>) =>
    req(`/advances/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  updateAdvanceLines: (id: string, lines: AdvanceLineInput[]) =>
    req(`/advances/${id}/lines`, { method: "PUT", body: JSON.stringify({ lines }) }),
  submitAdvance: (id: string) =>
    req(`/advances/${id}/submit`, { method: "POST", body: JSON.stringify({}) }) as Promise<{ ok: boolean; status: string; warning?: string }>,

  createClaim: (data: Record<string, unknown>) =>
    req("/claims", { method: "POST", body: JSON.stringify(data) }) as Promise<{ id: string }>,
  updateClaim: (id: string, data: Record<string, unknown>) =>
    req(`/claims/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  updateClaimTrips: (id: string, data: { trips: ClaimTripInput[]; extra_cost_amount: number; extra_cost_description?: string }) =>
    req(`/claims/${id}/trips`, { method: "PUT", body: JSON.stringify(data) }),
  uploadClaimReceipt: (id: string, file: { uri: string; name: string; type: string }) => {
    const form = new FormData();
    // React Native's FormData takes a { uri, name, type } file descriptor.
    form.append("file", file as unknown as Blob);
    return req(`/claims/${id}/upload-receipt`, { method: "POST", body: form });
  },
  deleteClaimReceipt: (id: string, receiptId: string) => req(`/claims/${id}/receipts/${receiptId}`, { method: "DELETE" }),
  submitClaim: (id: string) =>
    req(`/claims/${id}/submit`, { method: "POST", body: JSON.stringify({}) }) as Promise<{ ok: boolean; status: string }>,

  // --- AI Assistant (backend-v2 ai.routes.ts). The service, model, daily
  // limit and who may use it are all set on the portal (Settings > AI
  // Assistant, Roles & Permissions) - nothing about the AI lives in the app.
  // The chat itself streams: see src/lib/assistant.ts.
  assistantStatus: () => req("/ai/assistant/status") as Promise<AssistantStatus>,
  // My paid travel advances still to clear - the assistant greets with them.
  assistantReminders: () => req("/ai/assistant/reminders") as Promise<{ clearances: ClearanceDue[] }>,
  // My own model from the admin's list, or null for the default order.
  setAssistantModel: (pick: AssistantModelPick | null) =>
    req("/ai/assistant/my-model", { method: "PUT", body: JSON.stringify({ pick }) }) as Promise<{ my_model: AssistantModelPick | null }>,
  assistantConversations: () =>
    req("/ai/assistant/conversations") as Promise<{ items: { id: string; title: string | null; updated_at: string }[] }>,
  assistantConversation: (id: string) =>
    req(`/ai/assistant/conversations/${id}`) as Promise<{ messages?: { role: "user" | "assistant"; text: string; charts?: AssistantChartData[] }[] }>,
  deleteAssistantConversation: (id: string) => req(`/ai/assistant/conversations/${id}`, { method: "DELETE" }),

  // --- First sign-in: "Complete your profile" (same endpoint and payload as
  // the web portal's profile screen - auth.routes.ts POST /complete-profile).
  orgStructure: () => req("/auth/org-structure") as Promise<OrgStructure>,
  employmentTypes: () => req("/auth/employment-types") as Promise<{ code: string; name: string; active: boolean }[]>,
  completeProfile: (data: {
    full_name: string;
    department: string;
    division_id: string | null;
    section_id: string | null;
    team_id: string | null;
    employment_type: string;
    employee_no?: string;
  }) => req("/auth/complete-profile", { method: "POST", body: JSON.stringify(data) }) as Promise<{ token: string }>,
  updatePhone: (phone: string) => req("/auth/me/profile", { method: "PATCH", body: JSON.stringify({ phone }) }),
  /** The "add your phone number" prompt: what the person did, for the admins' report (sms.routes.ts). Fire-and-forget. */
  phonePromptEvent: (event: "SHOWN" | "SAVED" | "LATER") => {
    req("/sms/prompt-event", { method: "POST", body: JSON.stringify({ event }) }).catch(() => {});
  },

  /** Managers: their direct reports (reporting-lines.routes.ts GET /my-team). */
  myTeam: () => req("/reporting-lines/my-team") as Promise<MyTeamResponse>,

  // --- Delegating one's own approvals (auth.routes.ts /delegations, same as
  // the portal's Manager Delegations). The server enforces who may delegate
  // and to whom; /candidates returns exactly the people allowed.
  delegations: () => req("/auth/delegations") as Promise<Delegation[]>,
  delegationEligibility: () => req("/auth/delegations/eligibility") as Promise<{ eligible: boolean }>,
  delegationCandidates: () =>
    req("/auth/delegations/candidates") as Promise<{ id: string; full_name: string | null; email: string; employee_no: string | null; title: string | null; department: string | null }[]>,
  createDelegation: (data: {
    manager_id?: string;
    delegate_id: string;
    from_date?: string;
    to_date?: string;
    reason?: string;
    comments?: string;
    request_types?: string[];
  }) => req("/auth/delegations", { method: "POST", body: JSON.stringify(data) }) as Promise<Delegation>,
  endDelegation: (id: string) => req(`/auth/delegations/${id}/end`, { method: "POST", body: JSON.stringify({}) }) as Promise<Delegation>,
  requestTypes: () => req("/request-types") as Promise<{ code: string; name: string; is_active?: boolean; status?: string }[]>
};

export type Delegation = {
  id: string;
  manager_id: string;
  delegate_id: string;
  delegate_name: string | null;
  delegate_title?: string | null;
  from_date: string | null;
  to_date: string | null;
  active: boolean;
  reference: string | null;
  reason: string | null;
  comments: string | null;
  ended_at?: string | null;
  ended_by_name?: string | null;
  created_at: string;
  request_types: string[];
};

/** Roles that may always delegate (others only if on a workflow step that allows it). */
export const DELEGATING_ROLES = ["MANAGER", "HOD", "EXCO", "CEO"];

export type OrgStructure = {
  divisions?: { id: string; name: string; active?: boolean }[];
  departments?: { id: string; name: string; division_id: string | null; active?: boolean; is_business_partner?: boolean; division_ids?: string[] }[];
  sections?: { id: string; name: string; department_id: string | null; active?: boolean }[];
  teams?: { id: string; name: string; section_id: string | null; active?: boolean }[];
};

export type TeamMember = {
  id: string;
  full_name: string | null;
  email: string;
  phone?: string | null;
  title: string | null;
  role: string;
  department: string | null;
  is_active: boolean;
  pending_requests: number;
  total_requests: number;
  last_activity: string | null;
};

export type MyTeamResponse = {
  members: TeamMember[];
  active_delegation: { delegate_name?: string; from_date: string | null; to_date: string | null } | null;
  recent_activity: { id: string; action: string; entity_type: string; created_at: string; actor_name: string }[];
};

/** Roles that have a team (same list the backend's /reporting-lines/my-team allows). */
export const TEAM_ROLES = ["MANAGER", "HOD", "EXCO", "CEO", "ADMIN"];

// `createAdvance` / `createClearance` gate the "New" buttons; `advances` /
// `clearances` only show/hide the Home tiles that list existing requests.
/**
 * A Home tile for a process built on the server: opens /web?go=<go>. Icon is a
 * name from Home's WEB_TILE_ICONS, color one of the theme's tile colours.
 */
export type WebTile = { go: string; label: string; icon?: string; color?: string };

export type ModuleKey =
  | "advances"
  | "clearances"
  | "createAdvance"
  | "createClearance"
  | "overtime"
  | "standby"
  | "customProcesses"
  | "signADocument"
  | "maintenance"
  | "myTeam"
  | "delegation";

export type EmploymentType = "PERMANENT" | "INTERN" | "TEMPORARY" | string;

export type Profile = {
  id: string;
  /** Profile picture version (GET /avatars/:id?v=...), null = none. */
  avatar_v?: number | null;
  email: string;
  role: string;
  full_name: string | null;
  employee_no: string | null;
  department: string | null;
  division_name: string | null;
  section_name: string | null;
  team_name: string | null;
  employment_type: EmploymentType | null;
  profile_completed: boolean;
  phone?: string | null;
};

export type ChatMember = {
  id: string; full_name: string | null; email: string | null; title: string | null; role: string;
  /** One-to-one chats only, when they added one to their FlowDesk profile - the Call button. */
  phone?: string | null;
  /** Profile picture version, null = none (initials). */
  avatar_v?: number | null;
};
export type ChatConversation = {
  id: string;
  kind: "DIRECT" | "GROUP";
  title: string | null;
  created_at: string;
  last_message_at: string;
  muted: boolean;
  my_role: string;
  members: ChatMember[];
  last_message: {
    body: string;
    deleted: boolean;
    kind: "TEXT" | "SYSTEM";
    sender_id: string | null;
    sender_name: string | null;
    created_at: string;
    files: number;
  } | null;
  unread: number;
};
export type ChatFile = { id: string; name: string; mime: string | null; size: number };
/** One emoji on a message: who reacted with it. */
export type ChatReaction = { emoji: string; user_ids: string[]; names: string[] };
export type ChatMessage = {
  id: string;
  sender_id: string | null;
  sender_name: string | null;
  kind: "TEXT" | "SYSTEM";
  body: string;
  created_at: string;
  deleted: boolean;
  files: ChatFile[];
  reactions?: ChatReaction[];
};
export type ChatUpload = { uri: string; name: string; type: string; size?: number | null };

export type DirectoryUser = {
  id: string;
  full_name: string | null;
  email: string;
  employee_no: string | null;
  department: string | null;
  employment_type: EmploymentType | null;
  role: string;
  profile_completed: boolean | null;
  section_name?: string | null;
  division_name?: string | null;
  team_name?: string | null;
};

export type ModuleFlags = {
  salary_advance_enabled: boolean;
  loan_advance_enabled: boolean;
  salary_advance_max_payback_months: number;
  loan_advance_max_payback_months: number;
};

export type TravelLocation = { id: string; district: string | null; country: string | null; province: string | null; city: string | null; active: boolean };

export type TravelType = {
  id: string;
  code: string;
  name: string;
  location_mode: "DISTRICT" | "COUNTRY_CITY";
  rate_kind: "MEAL" | "DAILY";
  rate_general_staff: number | string;
  rate_exco: number | string;
  rate_ceo: number | string;
  currency: string | null;
  active: boolean;
  allowed_payment_methods: ("ECOCASH" | "BANK")[] | null;
  allow_external_beneficiary: boolean;
  locations: TravelLocation[];
};

export type Airport = { iata_code: string; name: string; city: string; country: string };

export type ExternalPayee = { id: string; full_name: string; organisation: string | null; category: string | null };

export type WorkflowStep = { position_type_code?: string; position_name?: string; approver_title?: string; approver_name?: string | null };

export type AdvanceLineInput = {
  line_date: string;
  location?: string;
  travel_meta?: Record<string, unknown>;
  meals_count?: number;
  dinner?: number;
};

export type ClaimTripInput = {
  trip_date: string;
  from_place?: string;
  to_place?: string;
  purpose?: string;
  km_travelled: number;
  petrol_allowance: number;
  breakfast: number;
  lunch: number;
  dinner: number;
  other_expenses: number;
};
