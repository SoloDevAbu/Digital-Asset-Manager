export function editImage(id?: number) {
  window.dispatchEvent(new CustomEvent("dam-edit-image", { detail: id ?? 0 }));
}
export const editable = (format: string) =>
  /^(jpe?g|png|webp|gif|tiff?)$/i.test(format);
