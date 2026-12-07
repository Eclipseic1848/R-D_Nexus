export async function expandSidebarGroup(page, name) {
  const nav = page.getByRole('navigation', { name: '主导航' });
  const toggle = nav.getByRole('button', { name, exact: true });
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

export async function openSidebarItem(page, group, name) {
  if (group) await expandSidebarGroup(page, group);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true }).click();
}
