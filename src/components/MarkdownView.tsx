import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownView({ content }: { content: string }) {
  if (!content) return null;
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          // Prevent unsolicited remote image requests from model output (Medium #20)
          img: ({ src, alt }) => (
            <a
              href={typeof src === "string" ? src : undefined}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-xs text-stone-600 no-underline hover:bg-stone-100"
              title={typeof src === "string" ? src : "外部图片已拦截自动加载"}
            >
              [图片: {alt || "点击查看外链"}]
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
