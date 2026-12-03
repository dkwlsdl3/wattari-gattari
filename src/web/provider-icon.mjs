export const providerBrands = new Map([
  ["codex", { name: "Codex", src: "/codex-icon.png" }],
  ["claude", { name: "Claude", src: "/claude-icon.svg" }],
]);

export function providerIcon(provider) {
  const brand = providerBrands.get(provider);
  if (!brand) return document.createTextNode(provider ?? "");
  const icon = new Image(20, 20);
  icon.className = "provider-icon";
  icon.src = brand.src;
  icon.alt = icon.title = brand.name;
  return icon;
}
