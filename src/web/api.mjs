export async function api(route, value, { signal } = {}) {
  const options = value === undefined ? { signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
    signal,
  };
  const response = await fetch(`/api/${route}`, options);
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.error?.message ?? `요청 실패 (${response.status})`), { status: response.status });
  }
  return result;
}
