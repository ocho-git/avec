import type { Directory } from './directory.ts';

export interface SocialPreview { title: string; description: string; image: string; url: string; private: boolean }
/** Link cards expose a project name, never its screenshots, members, emails or conversation. */
export async function socialPreview(url: URL, directory: Pick<Directory, 'previewName' | 'invitePreviewName'>): Promise<SocialPreview | undefined> {
  const project = /^\/c\/([A-Za-z0-9_-]{1,64})\/?$/.exec(url.pathname);
  const invite = /^\/join\/([A-Za-z0-9_-]{8,200})\/?$/.exec(url.pathname);
  if (!project && !invite) return;
  const name = project ? await directory.previewName(project[1]!) : await directory.invitePreviewName(invite![1]!);
  const title = invite ? name ? `Join ${name} on Avec` : 'You’re invited to Avec' : name ? `${name} · Avec` : 'A project on Avec';
  return {
    title, description: invite ? 'Join the project to explore its screens, leave feedback and build together.' : 'Explore the project’s screens, follow changes and collaborate on Avec. Sign in to open it.',
    image: `${url.origin}/social/${invite ? 'invite' : 'project'}-v1.png`,
    url: `${url.origin}${url.pathname}`, private: true,
  };
}
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]!);
export function socialHead(meta: SocialPreview): string {
  const tag = (key: string, value: string, property = false) => `<meta ${property ? 'property' : 'name'}="${key}" content="${escape(value)}" />`;
  return [
    tag('description', meta.description), tag('og:title', meta.title, true), tag('og:description', meta.description, true),
    tag('og:type', 'website', true), tag('og:site_name', 'Avec', true), tag('og:url', meta.url, true),
    tag('og:image', meta.image, true), tag('og:image:type', 'image/png', true), tag('og:image:width', '1200', true), tag('og:image:height', '630', true), tag('og:image:alt', meta.title, true),
    tag('twitter:card', 'summary_large_image'), tag('twitter:title', meta.title), tag('twitter:description', meta.description), tag('twitter:image', meta.image),
    ...(meta.private ? [tag('robots', 'noindex, nofollow'), tag('referrer', 'no-referrer')] : []),
  ].join('\n');
}
export function withSocialHead(html: string, meta: SocialPreview): string {
  return html.replace(/<title>[^<]*<\/title>/, `<title>${escape(meta.title)}</title>`)
    .replace(/<!-- social:start -->[\s\S]*?<!-- social:end -->/, socialHead(meta));
}
