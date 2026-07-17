import { AlertTriangle, CheckCircle2, Info, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

export function Button({ children, variant = "secondary", loading = false, icon, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost"; loading?: boolean; icon?: ReactNode }) {
  return <button {...props} disabled={props.disabled || loading} className={`c-button c-button--${variant} ${props.className || ""}`}>
    {loading ? <LoaderCircle size={16} className="c-spin" /> : icon}{children}
  </button>;
}

export function Status({ tone = "neutral", children }: { tone?: "success" | "warning" | "danger" | "info" | "neutral"; children: ReactNode }) {
  return <span className={`c-status c-status--${tone}`}>{children}</span>;
}

export function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <div className="c-empty"><div className="c-empty__icon"><Info size={20} /></div><strong>{title}</strong><p>{description}</p>{action}</div>;
}

export function ErrorState({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="c-error"><AlertTriangle size={18} /><div><strong>数据加载失败</strong><p>{message}</p>{retry && <Button onClick={retry}>重新加载</Button>}</div></div>;
}

export function Loading({ label = "正在加载数据" }: { label?: string }) {
  return <div className="c-loading"><LoaderCircle size={20} className="c-spin" /><span>{label}</span></div>;
}

export function Modal({ title, description, open, onClose, children, footer, width = "680px", layerClassName = "" }: { title: string; description?: string; open: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: string; layerClassName?: string }) {
  const layerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const layers = Array.from(document.querySelectorAll<HTMLElement>(".c-modal-layer"));
      if (layers.at(-1) !== layerRef.current) return;
      event.stopImmediatePropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);
  if (!open) return null;
  return <div ref={layerRef} className={`c-modal-layer ${layerClassName}`} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="c-modal" role="dialog" aria-modal="true" aria-label={title} style={{ maxWidth: width }}>
      <header><div><h2>{title}</h2>{description && <p>{description}</p>}</div><button className="c-icon-button" onClick={onClose} aria-label="关闭弹窗" title="关闭"><X size={18} /></button></header>
      <div className="c-modal__body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </section>
  </div>;
}

export type ToastItem = { id: number; tone: "success" | "error" | "info"; message: string };
export function Toasts({ items, dismiss }: { items: ToastItem[]; dismiss: (id: number) => void }) {
  return <div className="c-toasts" aria-live="polite">{items.map((item) => <div key={item.id} className={`c-toast c-toast--${item.tone}`}>
    {item.tone === "success" ? <CheckCircle2 size={17} /> : item.tone === "error" ? <AlertTriangle size={17} /> : <Info size={17} />}
    <span>{item.message}</span><button onClick={() => dismiss(item.id)} aria-label="关闭提示"><X size={14} /></button>
  </div>)}</div>;
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return <label className={`c-field ${error ? "c-field--error" : ""}`}><span>{label}</span>{children}{hint && <small>{hint}</small>}{error && <small>{error}</small>}</label>;
}
