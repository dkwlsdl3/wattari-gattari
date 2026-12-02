const UUID_SOURCE = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
export const UUID = new RegExp(`^${UUID_SOURCE}$`, "i");
const NATIVE_SESSION_ID = new RegExp(`^(claude|codex):${UUID_SOURCE}$`, "i");

export function targetProvider(target) {
  return /^(claude|codex):/.exec(target)?.[1];
}

export function isNativeSessionId(target, provider) {
  if (typeof target !== "string") return false;
  const match = NATIVE_SESSION_ID.exec(target);
  return Boolean(match && (!provider || match[1].toLowerCase() === provider));
}

export function matchSessionTarget(sessions, target) {
  const exact = sessions.filter(session => session.id === target);
  if (exact.length || isNativeSessionId(target)) return exact;

  const allowName = !UUID.test(target);
  return sessions.filter(session =>
    session.nativeId === target || session.sessionId === target || (allowName && session.name === target));
}
