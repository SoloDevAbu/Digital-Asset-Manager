api.runtime.onInstalled.addListener(() => {
  api.contextMenus.create({
    id: "image",
    title: "Save Image to Digital Asset Manager",
    contexts: ["image"],
    documentUrlPatterns: ["https://*/*", "http://*/*"],
  });
  api.contextMenus.create({
    id: "reference",
    title: "Save website to Digital Asset Manager",
    contexts: ["page"],
    documentUrlPatterns: ["https://*/*", "http://*/*"],
  });
});
async function collect(mode: string, tab?: TabInfo, image?: string) {
  tab ??= await activeTab();
  if (!tab || tab.incognito || !safeURL(tab.url)) return;
  const intent: Intent = {
    mode,
    tab: {
      id: tab.id,
      windowId: tab.windowId,
      url: tab.url,
      title: tab.title,
      incognito: tab.incognito,
    },
    image,
    created: Date.now(),
  };
  // Only transient extension memory, consumed once. No page data in local storage.
  await api.storage.session.set({ intent });
  try {
    await api.action.openPopup();
  } catch {
    await api.windows.create({
      url: api.runtime.getURL("popup.html"),
      type: "popup",
      width: 452,
      height: 670,
    });
  }
}
api.contextMenus.onClicked.addListener(
  (info, tab) => void collect(info.menuItemId, tab, info.srcUrl),
);
api.commands.onCommand.addListener((id, tab) => void collect(id, tab));
