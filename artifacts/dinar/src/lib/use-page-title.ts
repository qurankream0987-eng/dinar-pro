import { useEffect } from "react";

const SITE_TITLE = "JassimAI — جاسم، مساعدك الذكي";

/** The browser tab of a public page carries its own name; leaving the page gives the site's name back. */
export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    document.title = `${title} — JassimAI`;
    return () => { document.title = SITE_TITLE; };
  }, [title]);
}
