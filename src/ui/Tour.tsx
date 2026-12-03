import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, Check, GraduationCap, X } from "lucide-react";
import { useSettings } from "@/store/settings";
import { endTour, goToStep, startTour, TOURS, useTour } from "@/tutorial/tours";
import { openExternal } from "@/platform";
import { RELEASES_URL } from "@/core/release";
import { InlineText } from "./Markdown";
import { Dialog } from "./dialogs/Dialog";

const DOCS_URL = RELEASES_URL.replace(/\/releases$/, "/tree/main/docs/tutorials");

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** First visible element matching any selector in a comma-separated list. */
function findTarget(selector: string): Rect | null {
  for (const sel of selector.split(",")) {
    const el = document.querySelector<HTMLElement>(sel.trim());
    if (!el) {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  }
  return null;
}

const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b ||
  (!!a &&
    !!b &&
    Math.abs(a.left - b.left) < 1 &&
    Math.abs(a.top - b.top) < 1 &&
    Math.abs(a.width - b.width) < 1 &&
    Math.abs(a.height - b.height) < 1);

/** The running tour: a spotlight on the step's target and a card with the instructions. */
export function TourOverlay() {
  const { tourId, step } = useTour();
  const tour = TOURS.find((t) => t.id === tourId);
  const s = tour?.steps[step];
  const [rect, setRect] = useState<Rect | null>(null);
  const [completed, setCompleted] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  // Follow the target as panels open and the layout changes, and watch for the step's task.
  useEffect(() => {
    if (!s) {
      return;
    }
    setCompleted(false);
    let advanceTimer = 0;
    let fired = false;
    const poll = () => {
      const r = s.target ? findTarget(s.target) : null;
      setRect((prev) => (sameRect(prev, r) ? prev : r));
      if (!fired && s.done?.()) {
        fired = true;
        setCompleted(true);
        advanceTimer = window.setTimeout(() => goToStep(step + 1), 900);
      }
    };
    poll();
    const id = window.setInterval(poll, 200);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(advanceTimer);
    };
  }, [s, step]);

  // Place the card beside the target where there is room, else centred.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) {
      return;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 14;
    const clampX = (x: number) => Math.max(12, Math.min(x, innerWidth - w - 12));
    const clampY = (y: number) => Math.max(12, Math.min(y, innerHeight - h - 12));
    if (!rect) {
      setPos({ left: (innerWidth - w) / 2, top: (innerHeight - h) / 2 });
      return;
    }
    const right = rect.left + rect.width + gap;
    const left = rect.left - w - gap;
    const below = rect.top + rect.height + gap;
    const above = rect.top - h - gap;
    if (right + w < innerWidth - 12) {
      setPos({ left: right, top: clampY(rect.top) });
    } else if (left > 12) {
      setPos({ left, top: clampY(rect.top) });
    } else if (below + h < innerHeight - 12) {
      setPos({ left: clampX(rect.left), top: below });
    } else if (above > 12) {
      setPos({ left: clampX(rect.left), top: above });
    } else {
      // The target fills the screen (the viewport): sit in its lower right corner.
      setPos({
        left: clampX(rect.left + rect.width - w - gap),
        top: clampY(rect.top + rect.height - h - gap),
      });
    }
  }, [rect, step, tourId]);

  if (!tour || !s) {
    return null;
  }
  const last = step === tour.steps.length - 1;
  return (
    <div className="tour-layer" aria-live="polite">
      {rect ? (
        <div
          className="tour-spot"
          style={{
            left: rect.left - 6,
            top: rect.top - 6,
            width: rect.width + 12,
            height: rect.height + 12,
          }}
        />
      ) : (
        <div className="tour-dim" />
      )}
      <div
        ref={card}
        className="tour-card"
        style={pos}
        role="dialog"
        aria-label={`${tour.title}: ${s.title}`}
      >
        <header>
          <GraduationCap size={16} />
          <span className="muted">
            {tour.title} · {step + 1} of {tour.steps.length}
          </span>
          <span className="grow" />
          <button className="icon-btn" aria-label="End the tour" onClick={() => endTour(false)}>
            <X size={15} />
          </button>
        </header>
        <h3>
          {s.title}
          {completed && <Check size={16} className="tour-done" aria-label="Done" />}
        </h3>
        {s.body.split("\n\n").map((p, i) => (
          <p key={i}>
            <InlineText text={p} />
          </p>
        ))}
        <div className="tour-progress">
          {tour.steps.map((_, i) => (
            <span key={i} className={i <= step ? "on" : ""} />
          ))}
        </div>
        <footer>
          {step > 0 && (
            <button className="btn ghost sm" onClick={() => goToStep(step - 1)}>
              Back
            </button>
          )}
          <span className="grow" />
          {s.action && !completed && (
            <button className="btn sm" onClick={() => void s.action!.run()}>
              {s.action.label}
            </button>
          )}
          <button className="btn primary sm" onClick={() => goToStep(step + 1)}>
            {last ? "Finish" : "Next"}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** A one-time offer of the basics tour on first start. */
export function TourPrompt() {
  const seen = useSettings((s) => s.toursSeen);
  const tourId = useTour((s) => s.tourId);
  if (tourId || seen.includes("basics")) {
    return null;
  }
  const dismiss = () => useSettings.getState().update({ toursSeen: [...seen, "basics"] });
  return (
    <div className="tour-prompt" role="dialog" aria-label="Take the tour">
      <GraduationCap size={20} />
      <div className="col" style={{ gap: 2 }}>
        <b>New to URDF Forge?</b>
        <span className="muted">A 4-minute guided tour of the essentials.</span>
      </div>
      <div className="row">
        <button className="btn ghost sm" onClick={dismiss}>
          Not now
        </button>
        <button className="btn primary sm" onClick={() => startTour("basics")}>
          Start the tour
        </button>
      </div>
    </div>
  );
}

export function ToursDialog() {
  const seen = useSettings((s) => s.toursSeen);
  return (
    <Dialog title="Guided tours" icon={<GraduationCap size={18} />}>
      <p className="dim" style={{ margin: 0 }}>
        Tours point at the real controls and can do each step for you. They use the sample rover
        when no robot is open.
      </p>
      {TOURS.map((t) => (
        <button key={t.id} className="target" onClick={() => startTour(t.id)}>
          <GraduationCap size={18} />
          <span className="col" style={{ gap: 2, alignItems: "flex-start", textAlign: "left" }}>
            <span className="t1">{t.title}</span>
            <span className="t2">{t.summary}</span>
          </span>
          <span className="badge">
            {seen.includes(t.id) ? "done · " : ""}
            {t.minutes} min
          </span>
        </button>
      ))}
      <button className="btn ghost sm" onClick={() => openExternal(DOCS_URL)}>
        <BookOpen size={14} /> Step-by-step written tutorials
      </button>
    </Dialog>
  );
}
