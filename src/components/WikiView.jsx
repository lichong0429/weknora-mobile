import { useState, useEffect, useRef, useCallback } from 'react';
import { useAsync } from '../hooks/useApi.js';
import { Wiki } from '../api/endpoints.js';
import { get } from '../api/client.js';
import { getConfig } from '../config.js';
import { useI18n } from '../i18n/I18nContext.jsx';
import { buildWikiPageUrl, readWikiFavoriteSlugs, toggleWikiFavoriteSlug, writeWikiFavoriteSlugs } from '../utils/wikiPageActions.js';
import { MarkdownImage, resolveImageUrls } from './MarkdownImage.jsx';
import { useImageHydrate } from '../hooks/useImageHydrate.js';
import {
  BookOpen, Search, Loader2, AlertCircle, FileText, Folder, ChevronRight,
  BarChart3, LayoutGrid, List, ArrowLeft, Bug, Link2, Star, Share2
} from 'lucide-react';
import { clsx } from 'clsx';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import 'katex/dist/katex.min.css';
import { markdownUrlTransform } from '../utils/markdownUrl.js';
import { normalizeMathDelimiters } from '../utils/wikiMath.js';
import {
  BROWSE_FOLDER, BROWSE_TYPE, PAGE_SIZE,
  extractFolders, pageMeta, planSubfolderRequest, buildFolderListCall,
  buildRootSections, mergePages, hasMorePages, groupPagesByType, orderedTypes, typeLabel
} from '../utils/wikiBrowse.js';

// wiki 正文里的图片同样是 local:// / resource:// 等内部协议，
// 不放行会被 react-markdown 的默认清洗置空 → 图片不显示。
const mdUrlTransform = (url) => markdownUrlTransform(url, defaultUrlTransform);

// 页面类型分组顺序 / 标签来自 wikiBrowse.js（含 index 与未知类型，不再漏页）。
// 分层 slug（如 entity/tencent）按段编码，避免把 "/" 也转义
function encodeSlugPath(slug) {
  if (!slug) return '';
  return String(slug).split('/').map(encodeURIComponent).join('/');
}

// 将 WeKnora 维基语法 [[slug]] / [[slug|Title]] 转换为原始 HTML <span> 标签
// 使用 <span> 避免 WebView 对 <a> 标签的特殊处理（拦截、跳转等）
function preprocessWikiLinks(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (m, slug, title) => {
    const s = String(slug).trim();
    const t = (title && title.trim()) || s;
    if (!s) return m;
    // 生成 <span> 标签，模仿网页版 wiki-content-link 类名
    // 使用 span 而不是 a，避免 WebView 拦截链接点击
    return `<span class="wiki-content-link" data-slug="${s.replace(/"/g, '&quot;')}" style="color:#2563eb;text-decoration:underline;cursor:pointer;">${t}</span>`;
  });
}

// 将 HTML 正文里的 [[slug|Title]] 维基语法转换为可点击的 <span>
function preprocessWikiLinksHtml(html) {
  if (typeof html !== 'string') return '';
  return html.replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (m, slug, title) => {
    const s = String(slug).trim().replace(/"/g, '&quot;');
    const t = (title && title.trim()) || String(slug).trim();
    if (!s) return m;
    return `<span class="wiki-content-link" data-slug="${s}" style="color:#2563eb;text-decoration:underline;cursor:pointer;">${t}</span>`;
  });
}

// 用正则局部替换 img/srcset/a 的 URL 与 wiki 链接标记，不做全量 DOM 重排。
// 理由：DOMParser 全量解析再取 doc.body.innerHTML，在内容含畸形标签/裸 </body> 时会截断，
// 表现为"显示到某处就停"。正则只替换目标属性，其余原文原样保留。
function resolveMediaUrls(html) {
  if (!html || typeof html !== 'string') return html;

  // 1) <img src="..."> 与 <source srcset="..."> —— 复用公共实现，避免与
  //    KnowledgeDetail 各维护一份
  html = resolveImageUrls(html);
  // 2) 标记内部 wiki 链接（仅打标，不改变 href）
  html = html.replace(
    /(<a\b[^>]*?\bhref=)(["'])(.*?)\2([^>]*>)/gi,
    (m, pre, q, href, post) => {
      if (/^https?:\/\//i.test(href) || href.startsWith('//')) return m;
      const isWiki = /\/(wiki|knowledge-bases\/[^/]+\/wiki)\//i.test(href) || /^wiki:/i.test(href);
      const isInternalRelative = !href.startsWith('#') && !href.startsWith('mailto:') && !href.startsWith('tel:') && !href.startsWith('javascript:');
      if (isWiki || isInternalRelative) {
        // 追加 data-wiki-href 与 class（避免破坏原属性）
        return `${pre}${q}${href}${q}${post.replace(/>\s*$/, '')} data-wiki-href="${href.replace(/"/g, '&quot;')}" role="link">`;
      }
      return m;
    }
  );
  return html;
}

// initialSlug：从聊天正文的 [[wiki 页面]] 链接跳进来时，直接打开该页
function WikiView({ kbId, initialSlug }) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  // 默认按分类浏览（对齐网页端）；可切回按类型（保留旧视图）。
  const [browseMode, setBrowseMode] = useState(BROWSE_FOLDER);
  const [viewMode, setViewMode] = useState('tree');
  const [selectedPage, setSelectedPage] = useState(null);
  const [pageDetail, setPageDetail] = useState(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [favoriteSlugs, setFavoriteSlugs] = useState(() => readWikiFavoriteSlugs(kbId));
  const [pageActionBusy, setPageActionBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState(null);
  const [pageError, setPageError] = useState(null);

  useEffect(() => {
    setFavoriteSlugs(readWikiFavoriteSlugs(kbId));
    setActionNotice(null);
    setSelectedPage(null);
    setPageDetail(null);
  }, [kbId]);

  const selectedSlug = selectedPage
    ? String(pageDetail?.slug || selectedPage.slug || selectedPage.id || selectedPage.page_id || '').trim()
    : '';

  const handleToggleFavorite = () => {
    if (!selectedSlug) return;
    const next = toggleWikiFavoriteSlug(favoriteSlugs, selectedSlug);
    const saved = writeWikiFavoriteSlugs(kbId, next);
    if (saved) setFavoriteSlugs(next);
    setActionNotice({
      type: saved ? 'success' : 'error',
      key: saved
        ? (next.includes(selectedSlug) ? 'kbDetail.wikiFavoriteAdded' : 'kbDetail.wikiFavoriteRemoved')
        : 'kbDetail.wikiFavoriteSaveFailed'
    });
  };

  const handleSharePage = async () => {
    if (!selectedSlug || pageActionBusy) return;
    const cfg = getConfig();
    const url = buildWikiPageUrl(
      kbId,
      selectedSlug,
      typeof window !== 'undefined' ? window.location : null,
      cfg.webUrl || ''
    );
    if (!url) {
      setActionNotice({
        type: 'error',
        key: cfg.webUrl ? 'kbDetail.wikiShareFailed' : 'kbDetail.wikiShareNeedsWebUrl'
      });
      return;
    }

    setPageActionBusy(true);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: selectedPage?.title || pageDetail?.title || 'Wiki',
            text: t('kbDetail.wikiShareText'),
            url
          });
          setActionNotice({ type: 'success', key: 'kbDetail.wikiShareOpened' });
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }

      let copied = false;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(url);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (!copied && typeof document !== 'undefined') {
        const input = document.createElement('textarea');
        input.value = url;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        try {
          copied = document.execCommand('copy');
        } finally {
          document.body.removeChild(input);
        }
      }
      setActionNotice({
        type: copied ? 'success' : 'error',
        key: copied ? 'kbDetail.wikiShareCopied' : 'kbDetail.wikiShareFailed'
      });
    } catch {
      setActionNotice({ type: 'error', key: 'kbDetail.wikiShareFailed' });
    } finally {
      setPageActionBusy(false);
    }
  };

  const [pages, setPages] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState(null);
  const [loadErrors, setLoadErrors] = useState([]);
  const [showDebug, setShowDebug] = useState(false);
  const [pageLoadErrors, setPageLoadErrors] = useState([]);
  const [showPageDebug, setShowPageDebug] = useState(false);
  const observerRef = useRef();

  const { data: statsRes, loading: statsLoading } = useAsync(
    () => Wiki.getStats(kbId).catch(() => null),
    [kbId]
  );
  const stats = statsRes?.data || statsRes;

  const { data: graphRes } = useAsync(
    () => Wiki.getGraph(kbId).catch(() => null),
    [kbId]
  );
  const graph = graphRes?.data || graphRes;

  const { data: searchRes, loading: searchLoading } = useAsync(
    () => (debouncedQuery ? Wiki.searchPages(kbId, debouncedQuery, 30).catch(() => null) : Promise.resolve(null)),
    [kbId, debouncedQuery]
  );
  const searchResults = debouncedQuery ? extractList(searchRes) : null;

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 400);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setPage(1);
    setPages([]);
    setHasMore(true);
  }, [kbId, debouncedQuery]);

  const loadPages = useCallback(async (pageToLoad, isAppend = false) => {
    if (pageToLoad === 1) setListLoading(true);
    else setLoadingMore(true);
    setListError(null);
    setLoadErrors([]);

    const params = { page: pageToLoad, page_size: PAGE_SIZE };
    const attempts = [];

    const tryFetch = async (label, fn) => {
      try {
        const res = await fn();
        attempts.push({ source: label, ok: true, status: 'success' });
        const items = extractList(res);
        setPages((prev) => (pageToLoad === 1 ? items : [...prev, ...items]));
        const meta = res?.data || res;
        if (meta && typeof meta.total_pages === 'number') {
          setHasMore(pageToLoad < meta.total_pages);
        } else {
          setHasMore(items.length === PAGE_SIZE);
        }
        return true;
      } catch (err) {
        attempts.push({ source: label, ok: false, error: err.message });
        return false;
      }
    };

    const ok = await tryFetch('Wiki.listPages', () => Wiki.listPages(kbId, params))
      || await tryFetch('Wiki.getIndex', () => Wiki.getIndex(kbId, params))
      || await tryFetch('GET /knowledge-bases/{id}/wiki', () => get(`/knowledge-bases/${kbId}/wiki`, params))
      || await tryFetch('GET /knowledgebase/{id}/wiki/pages (legacy)', () => get(`/knowledgebase/${kbId}/wiki/pages`, params));

    if (!ok) {
      setLoadErrors(attempts);
      setListError('所有 Wiki 页面接口均无法获取数据，请确认该知识库已启用 Wiki 并检查后端版本。');
      if (pageToLoad === 1) setPages([]);
      setHasMore(false);
    }

    setListLoading(false);
    setLoadingMore(false);
  }, [kbId]);

  useEffect(() => {
    if (debouncedQuery) return;
    loadPages(page, page > 1);
  }, [debouncedQuery, loadPages, page]);

  const loadMore = useCallback(() => {
    if (loadingMore || !hasMore || debouncedQuery) return;
    setPage((p) => p + 1);
  }, [loadingMore, hasMore, debouncedQuery]);

  const lastItemRef = useCallback((node) => {
    if (listLoading || loadingMore) return;
    if (observerRef.current) observerRef.current.disconnect();
    observerRef.current = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) loadMore();
    }, { rootMargin: '100px' });
    if (node) observerRef.current.observe(node);
  }, [listLoading, loadingMore, loadMore]);

  const findPageByRef = useCallback((ref) => {
    if (!ref) return null;
    const norm = (s) => String(s || '').toLowerCase().trim();
    const r = norm(ref);
    const rSeg = r.split('/').pop();
    const matchVal = (val) => {
      const v = norm(val);
      if (!v) return false;
      return v === r || v.split('/').pop() === rSeg;
    };
    return pages.find((p) =>
      matchVal(p.slug) || matchVal(p.id) ||
      (p.title && norm(p.title) === r.replace(/-/g, ' '))
    );
  }, [pages]);

  const handleOpenPage = useCallback(async (page) => {
    setSelectedPage(page);
    setPageLoading(true);
    setPageError(null);
    setPageDetail(null);
    setPageLoadErrors([]);

    const rawId = page.id || page.page_id || page.slug || '';
    const rawSlug = page.slug || page.id || page.page_id || '';
    const seg = encodeSlugPath(rawId || rawSlug);
    const lastSeg = String(rawId || rawSlug).split('/').pop();

    // WeKnora 新版本（wechatopenai/weknora-app latest）把 wiki 路由改成了
    // 单数 `/knowledgebase/{kb_id}/wiki/...`，旧版带连字符的 `/knowledge-bases/` 会 404。
    // 这里按"新路径优先 + 旧路径兜底"的顺序试，兼容老后端。
    const pathSets = [
      `/knowledgebase/${kbId}/wiki/pages/`,
      `/knowledgebase/${kbId}/wiki/page/`,
      `/knowledgebase/${kbId}/wiki/`,
      `/api/v1/knowledgebase/${kbId}/wiki/pages/`,
      `/api/v1/knowledgebase/${kbId}/wiki/page/`,
      `/knowledge-bases/${kbId}/wiki/pages/`,
      `/knowledge-bases/${kbId}/wiki/page/`,
      `/knowledge-bases/${kbId}/wiki/`
    ];

    const attempts = [];
    for (const prefix of pathSets) {
      for (const id of [seg, encodeSlugPath(rawSlug), rawId, rawSlug, encodeSlugPath(lastSeg), lastSeg]) {
        if (!id) continue;
        const path = prefix + id;
        try {
          const res = await get(path);
          attempts.push({ source: path, ok: true, status: 'success' });
          setPageLoadErrors(attempts);
          setPageDetail(res?.data || res);
          setPageLoading(false);
          return;
        } catch (err) {
          attempts.push({ source: path, ok: false, error: err.message });
        }
      }
    }

    setPageLoadErrors(attempts);
    setPageError('所有 Wiki 详情接口均无法打开该页面，请确认后端路径。');
    setPageLoading(false);
  }, [kbId]);

  const openWikiRef = useCallback((ref) => {
    if (!ref) return;
    const match = findPageByRef(ref);
    if (match) {
      handleOpenPage(match);
    } else {
      handleOpenPage({ slug: ref, id: ref, title: ref });
    }
  }, [findPageByRef, handleOpenPage]);

  // 从聊天正文点 [[wiki 页面]] 跳进来时直接打开目标页。
  // openWikiRef 会先按已加载列表匹配，匹配不到就用 slug 直接请求，
  // 所以不依赖列表是否已经加载完；用 ref 记住已处理过的 slug，避免重复打开。
  const openedInitialSlugRef = useRef('');
  useEffect(() => {
    const slug = String(initialSlug || '').trim();
    if (!slug || openedInitialSlugRef.current === slug) return;
    openedInitialSlugRef.current = slug;
    openWikiRef(slug);
  }, [initialSlug, openWikiRef]);

  const extractWikiSlug = useCallback((raw) => {
      if (!raw || typeof raw !== 'string') return '';
      const href = raw.trim();
      if (href.startsWith('wiki:')) return href.slice(5).trim();
      let path = href.split('?')[0].split('#')[0];
      const kbWikiMatch = path.match(/\/knowledge-bases\/[^/]+\/wiki\/(?:pages|page)\/(.+)/i);
      if (kbWikiMatch) return decodeURIComponent(kbWikiMatch[1].replace(/^\/+|\/+$/g, ''));
      const wikiMatch = path.match(/\/wiki\/(.+)/i);
      if (wikiMatch) return decodeURIComponent(wikiMatch[1].replace(/^\/+|\/+$/g, ''));
      if (!/^https?:\/\//i.test(href) && !href.startsWith('//') && path) {
        return decodeURIComponent(path.split('/').pop().replace(/^\/+|\/+$/g, ''));
      }
      return '';
    }, []);

  // 用于 hydrate HTML 渲染路径里的 local:// 图片（dangerouslySetInnerHTML 渲染出的
  // <img> 没法走 React 的 MarkdownImage 组件，所以手动扫 DOM 走 blob 代理）
  const mdBodyRef = useRef(null);
  // 注意：pageContent / isHtml 必须在 useEffect 之前声明，否则 useEffect 的
  // 依赖数组 [pageContent, isHtml] 在求值时会触发 const 的 TDZ 错误，
  // 整个 WikiView 直接挂掉。1.1.92 没爆是因为当时根本没人点进过 wiki 详情页，
  // useEffect 那段代码从来没被执行过；1.2.2 改了空状态 UI 之后点进去立刻崩。
  const pageContent = pageDetail?.content || pageDetail?.body || pageDetail?.markdown || pageDetail?.text || pageDetail?.html || '';
  const isHtml = isHtmlContent(pageContent);
  // HTML 路径的图片 hydrate：把容器内的服务器图片换成经鉴权代理的 blob。
  // Markdown 路径不需要（由 components.img = MarkdownImage 处理）。
  useImageHydrate(mdBodyRef, pageContent, isHtml);

  // 处理内容中的链接点击 - 事件委托方式，模仿网页版实现
  const handleContentClick = useCallback((e) => {
  // 检查是否点击了 wiki 链接（span 方式）
  const linkEl = e.target.closest('.wiki-content-link');
  if (linkEl) {
      e.preventDefault();
      e.stopPropagation();
      const slug = linkEl.getAttribute('data-slug');
      if (slug) {
        openWikiRef(slug);
      }
      return;
    }
    
    // 检查是否点击了 HTML 中标记的 wiki 链接（data-wiki-href）
    const wikiLinkEl = e.target.closest('[data-wiki-href]');
    if (wikiLinkEl) {
      e.preventDefault();
      e.stopPropagation();
      const href = wikiLinkEl.getAttribute('data-wiki-href') || '';
      const slug = extractWikiSlug(href);
      if (slug) openWikiRef(slug);
      return;
    }
    
    // 检查是否点击了普通链接
    const aEl = e.target.closest('a[href]');
    if (aEl) {
      const href = aEl.getAttribute('href') || '';
      // 如果是外部链接，在新窗口打开
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault();
        e.stopPropagation();
        window.open(href, '_blank');
        return;
      }
      // 如果是 wiki 相关链接
      if (href.includes('/wiki/') || href.includes('/knowledge-bases/')) {
        e.preventDefault();
        e.stopPropagation();
        const slug = extractWikiSlug(href);
        if (slug) openWikiRef(slug);
        return;
      }
    }
    
    // 检查是否点击了图片
    const imgEl = e.target.closest('img');
    if (imgEl) {
      const src = imgEl.getAttribute('src');
      if (src) {
        console.log('Image clicked:', src);
      }
    }
  }, [openWikiRef, extractWikiSlug]);

  const grouped = groupPagesByType(pages);
  const typeOrder = orderedTypes(grouped);

  // 注意：pageContent / isHtml 已经在 useEffect 之前声明过了（见上方 useEffect 块前），
  // 这里不要重复声明。1.1.92/1.2.2 的 bug 就是因为 pageContent 在 useEffect 之后才
  // 声明，导致 useEffect 的依赖数组 [pageContent, isHtml] 求值时触发 TDZ 错误。

  const statsLinks = (stats && typeof stats.total_links === 'number') ? stats.total_links : null;
  const graphLinks = (graph && Array.isArray(graph.edges)) ? graph.edges.length : null;
  const pagesLinkSum = pages.reduce((s, p) =>
    s + (Array.isArray(p.out_links) ? p.out_links.length : 0)
      + (Array.isArray(p.in_links) ? p.in_links.length : 0), 0);
  const totalLinks = statsLinks ?? graphLinks ?? pagesLinkSum ?? 0;

  const totalPages = (stats && typeof stats.total_pages === 'number') ? stats.total_pages : pages.length;
  const pendingIssues = (stats && typeof stats.pending_issues === 'number') ? stats.pending_issues : 0;

  const outLinks = Array.isArray(pageDetail?.out_links) ? pageDetail.out_links : [];
  const inLinks = Array.isArray(pageDetail?.in_links) ? pageDetail.in_links : [];

  if (selectedPage) {
    // isHtml 已在 useEffect 之前声明过了（见上方 useEffect 块前），这里直接用
    // 先把 \(...\) / \[...\] 归一成 $...$ / $$...$$，再处理 wiki 链接：
    // remark-math 只认美元符号分隔符，不转换的话这类公式会原样显示成文本。
    const mdSource = preprocessWikiLinks(normalizeMathDelimiters(pageContent));
    // 详情页类型标签：取列表项或详情响应里的 page_type，都没有时显示「页面」
    const detailType = selectedPage.page_type || pageDetail?.page_type;
    return (
      <div className="fixed inset-0 z-40 flex flex-col bg-gray-50">
        <header className="safe-top flex items-center gap-2 bg-white px-4 py-3 shadow-sm">
          <button
            onClick={() => { setSelectedPage(null); setPageDetail(null); }}
            className="flex items-center gap-1 text-sm text-gray-600 active:scale-95"
          >
            <ArrowLeft className="h-5 w-5" /> 返回
          </button>
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-gray-900">
            {selectedPage.title || pageDetail?.title}
          </h2>
          <button
            type="button"
            onClick={handleToggleFavorite}
            disabled={!selectedSlug}
            aria-label={t(favoriteSlugs.includes(selectedSlug) ? 'kbDetail.wikiUnfavorite' : 'kbDetail.wikiFavorite')}
            title={t(favoriteSlugs.includes(selectedSlug) ? 'kbDetail.wikiUnfavorite' : 'kbDetail.wikiFavorite')}
            className="rounded-lg p-2 text-amber-500 disabled:text-gray-300"
          >
            <Star className="h-5 w-5" fill={favoriteSlugs.includes(selectedSlug) ? 'currentColor' : 'none'} />
          </button>
          <button
            type="button"
            onClick={handleSharePage}
            disabled={!selectedSlug || pageActionBusy}
            aria-label={t('kbDetail.wikiShare')}
            title={t('kbDetail.wikiShare')}
            className="rounded-lg p-2 text-blue-600 disabled:text-gray-300"
          >
            {pageActionBusy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Share2 className="h-5 w-5" />}
          </button>
        </header>
        {actionNotice && (
          <div
            role="status"
            className={clsx(
              'mx-4 mt-2 rounded-xl px-3 py-2 text-xs',
              actionNotice.type === 'error' ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'
            )}
          >
            {t(actionNotice.key)}
          </div>
        )}
        <div className="flex-1 overflow-y-auto no-scrollbar pb-20">
          <div className="p-4">
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <div className="mb-3 flex flex-wrap gap-2">
                <span className="rounded-lg bg-blue-50 px-2 py-1 text-xs text-blue-600">
                  {detailType ? typeLabel(detailType) : '页面'}
                </span>
                {(selectedPage.version || pageDetail?.version) && (
                  <span className="rounded-lg bg-gray-100 px-2 py-1 text-xs text-gray-600">
                    v{selectedPage.version || pageDetail?.version}
                  </span>
                )}
              </div>
              {pageLoading ? (
                <div className="py-8 text-center text-sm text-gray-500">
                  <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> 加载中…
                </div>
              ) : pageError ? (
                <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
                  <p className="font-medium">{pageError}</p>
                  <button
                    onClick={() => setShowPageDebug((s) => !s)}
                    className="mt-2 flex items-center gap-1 text-xs text-gray-600"
                  >
                    <Bug className="h-3 w-3" /> {showPageDebug ? '隐藏调试' : '显示调试'}
                  </button>
                  {showPageDebug && pageLoadErrors.length > 0 && (
                    <div className="mt-2 rounded-lg bg-gray-900 p-2 text-xs text-gray-100">
                      {pageLoadErrors.map((a, i) => (
                        <div key={i} className={a.ok ? 'text-green-400' : 'text-red-400'}>
                          {a.ok ? '✓' : '✗'} {a.source}: {a.ok ? a.status : a.error}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : pageContent ? (
                <>
                  {/* 内容完整性提示：后端返回的原始内容字符数（帮助区分后端截断 vs 前端渲染截断） */}
                  {showPageDebug && (
                    <div className="mb-3 rounded-lg bg-gray-900 p-2 text-[11px] text-gray-100">
                      原始内容 {pageContent.length} 字符 · 判定为 {isHtml ? 'HTML' : 'Markdown'} 渲染
                      {pageContent.length < 2000 && '（较短，疑似后端截断）'}
                    </div>
                  )}
                  <div className="md-body" ref={mdBodyRef} onClick={handleContentClick}>
                    {isHtml ? (
                      <div dangerouslySetInnerHTML={{ __html: cleanHtml(resolveMediaUrls(preprocessWikiLinksHtml(pageContent))) }} />
                    ) : (
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm, remarkMath]}
                        rehypePlugins={[rehypeKatex, rehypeRaw]}
                        urlTransform={mdUrlTransform}
                        components={{
                          img: MarkdownImage
                        }}
                      >{mdSource}</ReactMarkdown>
                    )}
                  </div>

                  {(outLinks.length > 0 || inLinks.length > 0) && (
                    <div className="mt-5 border-t border-gray-100 pt-4">
                      {outLinks.length > 0 && (
                        <LinkSection title="本页链接" links={outLinks} onOpen={openWikiRef} />
                      )}
                      {inLinks.length > 0 && (
                        <LinkSection title="反向链接" links={inLinks} onOpen={openWikiRef} />
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="py-6 text-center">
                  <BookOpen className="mx-auto mb-2 h-10 w-10 text-gray-300" />
                  <p className="text-sm text-gray-500">暂无内容</p>
                  <p className="mt-1 text-xs text-gray-400">
                    该 Wiki 页面可能尚未生成，或后端返回的字段格式不包含 content/text/markdown/html
                  </p>
                  {showPageDebug && pageLoadErrors.length > 0 && (
                    <div className="mt-3 text-left">
                      <p className="text-xs font-semibold text-gray-600">接口尝试记录（点上方调试按钮重新打开）</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-2xl bg-white p-3 shadow-sm text-center">
          <BarChart3 className="mx-auto mb-1 h-5 w-5 text-blue-600" />
          <p className="text-xs text-gray-500">页面</p>
          <p className="text-lg font-bold text-gray-900">
            {statsLoading ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : totalPages}
          </p>
        </div>
        <div className="rounded-2xl bg-white p-3 shadow-sm text-center">
          <BookOpen className="mx-auto mb-1 h-5 w-5 text-green-600" />
          <p className="text-xs text-gray-500">链接</p>
          <p className="text-lg font-bold text-gray-900">
            {statsLoading ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : totalLinks}
          </p>
        </div>
        <div className="rounded-2xl bg-white p-3 shadow-sm text-center">
          <AlertCircle className="mx-auto mb-1 h-5 w-5 text-amber-600" />
          <p className="text-xs text-gray-500">问题</p>
          <p className="text-lg font-bold text-gray-900">
            {statsLoading ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : pendingIssues}
          </p>
        </div>
      </div>

      {/* 浏览方式：默认「按分类」（对齐网页端），可切「按类型」（旧视图）。
          搜索时无论哪种模式都走统一搜索结果，不受影响。 */}
      <div className="flex rounded-xl bg-gray-100 p-1">
        <button
          onClick={() => setBrowseMode(BROWSE_FOLDER)}
          className={clsx(
            'flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium transition-colors',
            browseMode === BROWSE_FOLDER ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500'
          )}
        >
          <Folder className="h-3.5 w-3.5" /> 按分类
        </button>
        <button
          onClick={() => setBrowseMode(BROWSE_TYPE)}
          className={clsx(
            'flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium transition-colors',
            browseMode === BROWSE_TYPE ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500'
          )}
        >
          <LayoutGrid className="h-3.5 w-3.5" /> 按类型
        </button>
      </div>

      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 Wiki 页面…"
            className="w-full rounded-xl border border-gray-300 py-2.5 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        {browseMode === BROWSE_TYPE && (
          <button
            onClick={() => setViewMode(viewMode === 'tree' ? 'list' : 'tree')}
            className="rounded-xl bg-white p-2.5 shadow-sm text-gray-600"
            title={viewMode === 'tree' ? '切换为列表' : '切换为树形'}
          >
            {viewMode === 'tree' ? <List className="h-5 w-5" /> : <LayoutGrid className="h-5 w-5" />}
          </button>
        )}
      </div>

      {favoriteSlugs.length > 0 && (
        <section className="rounded-2xl bg-white p-3 shadow-sm" aria-label={t('kbDetail.wikiFavoritesTitle')}>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-gray-700">
            <Star className="h-3.5 w-3.5 text-amber-500" fill="currentColor" />
            {t('kbDetail.wikiFavoritesTitle')} ({favoriteSlugs.length})
          </h3>
          <div className="flex flex-wrap gap-2">
            {favoriteSlugs.map((slug) => {
              const match = pages.find((item) => String(item.slug || item.id || '') === slug);
              return (
                <button
                  key={slug}
                  type="button"
                  onClick={() => openWikiRef(slug)}
                  className="max-w-full truncate rounded-full bg-amber-50 px-3 py-1.5 text-xs text-amber-800 active:scale-95"
                  title={match?.title || slug}
                >
                  {match?.title || slug}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {(loadErrors.length > 0 || listError) && (
        <button
          onClick={() => setShowDebug((s) => !s)}
          className="flex items-center gap-1 text-xs text-gray-500"
        >
          <Bug className="h-3 w-3" /> {showDebug ? '隐藏调试信息' : '显示调试信息'}
        </button>
      )}
      {showDebug && loadErrors.length > 0 && (
        <div className="rounded-xl bg-gray-900 p-3 text-xs text-gray-100">
          <p className="mb-1 font-semibold">接口尝试记录：</p>
          <ul className="space-y-1">
            {loadErrors.map((a, i) => (
              <li key={i} className={a.ok ? 'text-green-400' : 'text-red-400'}>
                {a.ok ? '✓' : '✗'} {a.source}: {a.ok ? a.status : a.error}
              </li>
            ))}
          </ul>
        </div>
      )}

      {debouncedQuery && (
        <div className="space-y-2">
          {searchLoading && (
            <div className="py-4 text-center text-sm text-gray-500">
              <Loader2 className="mx-auto mb-1 h-4 w-4 animate-spin" /> 搜索中…
            </div>
          )}
          {searchResults?.length === 0 && (
            <div className="py-4 text-center text-sm text-gray-500">未找到相关页面</div>
          )}
          {searchResults?.map((page) => (
            <PageCard key={page.slug || page.id} page={page} onClick={() => handleOpenPage(page)} />
          ))}
        </div>
      )}

      {!debouncedQuery && browseMode === BROWSE_FOLDER && (
        <FolderBrowser kbId={kbId} onOpenPage={handleOpenPage} />
      )}

      {!debouncedQuery && browseMode === BROWSE_TYPE && (
        <div className="space-y-3">
          {listLoading && page === 1 && (
            <div className="py-8 text-center text-sm text-gray-500">
              <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> 加载 Wiki…
            </div>
          )}
          {listError && (
            <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
              <p className="font-medium">{listError}</p>
              <p className="mt-1 text-xs">建议：在网页端打开 Wiki，按 F12 查看 Network 里实际请求的接口路径，然后反馈给我。</p>
            </div>
          )}

          {!listLoading && !listError && pages.length === 0 && (
            <div className="py-8 text-center text-sm text-gray-500">
              <BookOpen className="mx-auto mb-2 h-8 w-8 text-gray-300" />
              <p>暂无 Wiki 页面</p>
              <p className="mt-1 text-xs text-gray-400">如果网页端有内容，请确认知识库已启用 Wiki，或点击上方「显示调试信息」查看接口返回。</p>
            </div>
          )}

          {viewMode === 'tree' ? (
            typeOrder.map((type) => {
              const items = grouped[type] || [];
              if (items.length === 0) return null;
              return (
                <div key={type} className="rounded-2xl bg-white p-3 shadow-sm">
                  <h4 className="mb-2 text-sm font-semibold text-gray-900">
                    {typeLabel(type)}
                    <span className="ml-1 text-xs font-normal text-gray-500">({items.length})</span>
                  </h4>
                  <div className="space-y-1">
                    {items.map((page, idx) => (
                      <PageItem
                        key={page.slug || page.id}
                        page={page}
                        onClick={() => handleOpenPage(page)}
                        ref={idx === items.length - 1 ? lastItemRef : null}
                      />
                    ))}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="rounded-2xl bg-white p-3 shadow-sm">
              <div className="space-y-1">
                {pages.map((page, idx) => (
                  <PageItem
                    key={page.slug || page.id}
                    page={page}
                    onClick={() => handleOpenPage(page)}
                    ref={idx === pages.length - 1 ? lastItemRef : null}
                  />
                ))}
              </div>
            </div>
          )}

          {(loadingMore || listLoading) && page > 1 && (
            <div className="py-3 text-center text-sm text-gray-500">
              <Loader2 className="mx-auto mb-1 h-4 w-4 animate-spin" /> 加载中…
            </div>
          )}

          {!hasMore && pages.length > 0 && !debouncedQuery && (
            <div className="py-3 text-center text-xs text-gray-400">已加载全部 {pages.length} 个 Wiki 页面</div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 按分类浏览（对齐网页端 Wiki 左侧目录树）。
 *
 * 数据模型（实测）：
 *   - 根 folders 来自 /wiki/folders；page_count 是递归计数，不能直接当直连页数。
 *   - 每个 folder 展开时才请求 /wiki/pages?folder_id=<id>，避免首屏几十个并发请求。
 *   - has_children 为真时再请求 /wiki/folders?parent_id=<id> 拿子分类。
 *   - 未分类页面（folder_id=''）单独一个节点，否则这 101 条永远看不到。
 */
function FolderBrowser({ kbId, onOpenPage }) {
  const [roots, setRoots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const folderRes = await Wiki.listFolders(kbId).catch(() => null);
        const folders = extractFolders(folderRes);
        // 未分类总数：拿 1 条只为读 total，不为渲染
        let unfiledTotal = 0;
        try {
          const call = buildFolderListCall(kbId, { id: '' }, 1, 1);
          const res = await get(call.path, call.params);
          unfiledTotal = pageMeta(res).total || 0;
        } catch {}
        if (!alive) return;
        setRoots(buildRootSections(folders, unfiledTotal));
      } catch (e) {
        if (alive) setError(e?.message || '加载分类失败');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [kbId]);

  if (loading) {
    return (
      <div className="py-10 text-center text-sm text-gray-500">
        <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> 加载分类…
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
        <p className="font-medium">{error}</p>
        <p className="mt-1 text-xs">该知识库可能未启用 Wiki 分类，或后端版本较旧。可切换到「按类型」查看。</p>
      </div>
    );
  }
  if (roots.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-gray-500">
        <Folder className="mx-auto mb-2 h-8 w-8 text-gray-300" />
        <p>暂无分类</p>
        <p className="mt-1 text-xs text-gray-400">可切换到「按类型」查看全部页面。</p>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      {roots.map((folder) => (
        <FolderNode
          key={folder.id || 'unfiled'}
          kbId={kbId}
          folder={folder}
          depth={0}
          onOpenPage={onOpenPage}
        />
      ))}
    </div>
  );
}

/** 单个分类节点：可展开，递归渲染子分类 + 直连页面（分页）。 */
function FolderNode({ kbId, folder, depth, onOpenPage }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [subFolders, setSubFolders] = useState([]);
  const [meta, setMeta] = useState({ total: null, totalPages: null });
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const loadPage = useCallback(async (pageToLoad) => {
    setLoading(true);
    setError(null);
    try {
      const call = buildFolderListCall(kbId, folder, pageToLoad, PAGE_SIZE);
      const res = await get(call.path, call.params);
      const list = extractList(res);
      const m = pageMeta(res);
      setMeta(m);
      setItems((prev) => mergePages(prev, list, pageToLoad));
      setMore(hasMorePages(m, pageToLoad, (pageToLoad - 1) * PAGE_SIZE + list.length, PAGE_SIZE));
      setPage(pageToLoad);
    } catch (e) {
      setError(e?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, [kbId, folder.id, folder._unfiled]);

  const toggle = () => {
    if (!open && items.length === 0 && !loading) {
      loadPage(1);
      // 子分类只在首次展开时拉一次
      if (folder.has_children) {
        const params = planSubfolderRequest(folder.id) || {};
        Wiki.listFolders(kbId, params.parent_id || '').then((res) => {
          setSubFolders(extractFolders(res));
        }).catch(() => setSubFolders([]));
      }
    }
    setOpen((v) => !v);
  };

  const count = Number(folder.page_count) || 0;
  const label = folder.name || '未命名分类';

  return (
    <div className={depth > 0 ? 'ml-3 border-l border-gray-100 pl-2' : ''}>
      <button
        onClick={toggle}
        className="flex w-full items-center gap-2 rounded-xl bg-white p-3 text-left shadow-sm active:bg-gray-50"
      >
        <ChevronRight className={clsx('h-4 w-4 shrink-0 text-gray-400 transition-transform', open && 'rotate-90')} />
        <Folder className={clsx('h-4 w-4 shrink-0', folder._unfiled ? 'text-gray-400' : 'text-blue-500')} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-900">{label}</span>
        <span className="shrink-0 text-xs text-gray-400">{count}</span>
      </button>

      {open && (
        <div className="space-y-1 py-1">
          {loading && items.length === 0 && (
            <div className="py-3 text-center text-xs text-gray-500">
              <Loader2 className="mx-auto mb-1 h-4 w-4 animate-spin" /> 加载中…
            </div>
          )}
          {error && <div className="px-3 py-2 text-xs text-red-600">{error}</div>}

          {subFolders.map((sub) => (
            <FolderNode
              key={sub.id}
              kbId={kbId}
              folder={sub}
              depth={depth + 1}
              onOpenPage={onOpenPage}
            />
          ))}

          {items.map((p) => (
            <button
              key={p.slug || p.id}
              onClick={() => onOpenPage(p)}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left active:bg-gray-50"
            >
              <FileText className="h-3.5 w-3.5 shrink-0 text-gray-400" />
              <span className="min-w-0 flex-1 truncate text-xs text-gray-700">{p.title || p.slug || p.id}</span>
            </button>
          ))}

          {!loading && !error && items.length === 0 && subFolders.length === 0 && (
            <div className="px-3 py-2 text-xs text-gray-400">该分类暂无页面</div>
          )}

          {more && (
            <button
              onClick={() => loadPage(page + 1)}
              disabled={loading}
              className="w-full py-2 text-center text-xs text-blue-600 disabled:text-gray-400"
            >
              {loading ? '加载中…' : '加载更多'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function LinkSection({ title, links, onOpen }) {
  return (
    <div className="mb-3">
      <p className="mb-2 flex items-center gap-1 text-xs font-semibold text-gray-500">
        <Link2 className="h-3.5 w-3.5" /> {title}（{links.length}）
      </p>
      <div className="flex flex-wrap gap-2">
        {links.map((ref, i) => (
          <button
            key={i}
            onClick={() => onOpen(ref)}
            className="rounded-full bg-blue-50 px-3 py-1.5 text-xs text-blue-700 active:scale-95"
          >
            {ref}
          </button>
        ))}
      </div>
    </div>
  );
}

function extractList(res) {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  const data = res.data ?? res;
  if (Array.isArray(data)) return data;
  const candidates = [data?.pages, data?.items, data?.results, data?.records, data?.list, data?.data];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  return [];
}

function hasKey(obj, key) {
  return obj && typeof obj === 'object' && key in obj;
}

function groupByType(pages) {
  return pages.reduce((acc, page) => {
    const type = page.page_type || 'other';
    if (!acc[type]) acc[type] = [];
    acc[type].push(page);
    return acc;
  }, {});
}

function isHtmlContent(text) {
  if (typeof text !== 'string') return false;
  const tagPattern = /<[^\s<>/][^<>]*>/i;
  const hasHtmlTags = tagPattern.test(text);
  const hasMarkdown = /^#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|^\[.*\]\(.*\)|^\*\*.*\*\*|^__.*__|^`.*`|^```/m.test(text);
  return hasHtmlTags && !hasMarkdown;
}

// 移除 script/style/iframe 块。注意：只删除「有闭合标签」的块（非贪婪匹配最近的闭合）；
// 若标签未闭合则整个正则不匹配、原文保留——避免贪婪匹配把后续全部正文误删
// （那是"显示到某处就停，后面没了"的典型根因）。
function cleanHtml(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/on\w+\s*=/gi, 'data-disabled=')
    .replace(/javascript:/gi, 'disabled:');
}

function PageCard({ page, onClick }) {
  return (
    <div
      onClick={onClick}
      className="flex items-start gap-3 rounded-xl bg-white p-3 shadow-sm active:scale-95"
    >
      <div className="rounded-lg bg-blue-50 p-2 text-blue-600">
        <FileText className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <h4 className="text-sm font-semibold text-gray-900">{page.title}</h4>
        <p className="text-xs text-gray-500 line-clamp-2">{page.summary || page.slug || page.id}</p>
      </div>
      <ChevronRight className="h-5 w-5 text-gray-400" />
    </div>
  );
}

const PageItem = ({ page, onClick, ref }) => (
  <div
    ref={ref}
    onClick={onClick}
    className="flex items-center gap-2 rounded-xl p-2 active:bg-gray-50"
  >
    <Folder className="h-4 w-4 shrink-0 text-gray-400" />
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-medium text-gray-900">{page.title}</p>
      <p className="truncate text-xs text-gray-500">{page.summary || page.slug || page.id}</p>
    </div>
    <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" />
  </div>
);

export default WikiView;
