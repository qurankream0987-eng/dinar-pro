import { useId } from "react";
import { describeDrawing, type Drawing, layoutDrawing } from "./explain-drawing";
import { textDirection } from "./rich-text";

/** Draws what explain-drawing.ts placed. Every colour comes from the page's own styles. */
export function ExplainDrawing({ drawing }: { drawing: Drawing }) {
  const head = useId();
  const layout = layoutDrawing(drawing);
  const notes = layout.notesBelow ? drawing.nodes.filter((node) => node.note) : [];
  return (
    <figure className="answer-card answer-drawing" data-testid="answer-drawing" data-kind={layout.asSteps ? "STEPS" : drawing.kind} dir="rtl">
      {drawing.title && <figcaption className="answer-card-title">{drawing.title}</figcaption>}
      <svg viewBox={`0 ${layout.top ?? 0} ${layout.width} ${Math.ceil(layout.height)}`} role="img" aria-label={describeDrawing(drawing)}>
        <defs>
          <marker id={head} viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M1 1 L7 4 L1 7" className="answer-drawing-head" />
          </marker>
        </defs>
        {layout.arrows.map((arrow, index) => (
          <g key={index} className="answer-drawing-link" style={{ ["--delay" as string]: `${index * 90 + 120}ms` }}>
            <path d={arrow.d} {...(arrow.plain ? {} : { markerEnd: `url(#${head})` })} />
          </g>
        ))}
        {layout.boxes.map((item, index) => {
          const middle = item.number && !layout.notesBelow ? item.x + (item.w - 34) / 2 : item.x + item.w / 2;
          return (
            <g key={index} className={`answer-drawing-node tone-${item.tone}${item.center ? " is-center" : ""}`} style={{ ["--delay" as string]: `${index * 90}ms` }}>
              <rect x={item.x} y={item.y} width={item.w} height={item.h} rx="12" />
              {item.number && !layout.notesBelow && (
                <>
                  <circle cx={item.x + item.w - 24} cy={item.y + item.h / 2} r="13" />
                  <text x={item.x + item.w - 24} y={item.y + item.h / 2 + 5} className="is-number">{item.number}</text>
                </>
              )}
              <text direction={textDirection(item.lines.join(" ")) ?? "rtl"}>
                {item.lines.map((line, row) => <tspan key={row} x={middle} y={item.y + 25 + row * 18}>{line}</tspan>)}
              </text>
              {item.note.length > 0 && (
                <text className="is-note" direction={textDirection(item.note.join(" ")) ?? "rtl"}>
                  {item.note.map((line, row) => <tspan key={row} x={middle} y={item.y + 25 + item.lines.length * 18 + row * 15}>{line}</tspan>)}
                </text>
              )}
            </g>
          );
        })}
        {layout.arrows.map((arrow, index) => arrow.label && (
          <text key={index} x={arrow.x} y={arrow.y} className="answer-drawing-label" direction={textDirection(arrow.label) ?? "rtl"}>{arrow.label}</text>
        ))}
      </svg>
      {notes.length > 0 && (
        <ul>
          {notes.map((node) => <li key={node.text} dir={textDirection(node.text)}><strong>{node.text}:</strong> {node.note}</li>)}
        </ul>
      )}
    </figure>
  );
}
