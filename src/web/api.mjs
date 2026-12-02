export async function api(route, value) {
  const options = value === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
  };
  const response = await fetch(`/api/${route}`, options);
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.error?.message ?? `요청 실패 (${response.status})`), { status: response.status });
  }
  return result;
}
