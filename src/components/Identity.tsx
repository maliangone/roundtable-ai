import { iconFor } from "../../shared/brands.ts";

export function Brand({ source, size = 17, hidden = false }: {
  source: Parameters<typeof iconFor>[0]; size?: number; hidden?: boolean;
}) {
  const name = iconFor(source, hidden);
  const fallback = ["local", "custom", "anonymous", "unknown"].includes(name);
  return <img className="brand-mark" width={size} height={size} aria-hidden alt=""
    src={`/${fallback ? "identities" : "brands"}/${name}.svg`}
    onError={e => {
      const img = e.currentTarget;
      if (img.getAttribute("src") !== "/identities/unknown.svg") img.src = "/identities/unknown.svg";
    }} />;
}

const crew = [
  ["#6897f7", "cat"], ["#ad87ed", "bear"], ["#47c6a3", "rabbit"], ["#ffc15a", "sprout"],
  ["#ff826b", "fox"], ["#5bd1e5", "headset"], ["#ff92c7", "rabbit"], ["#8785f9", "cat"],
  ["#a9d956", "bear"], ["#ffa566", "sprout"],
] as const;

export function Avatar({ label, size = 32, active = false }: { label: string; size?: number; active?: boolean }) {
  const index = label.slice(-1).charCodeAt(0) - 65;
  const [shell, shape] = crew[index] ?? crew[0];
  return <svg className="seat-face" data-active={active} viewBox="0 0 48 48"
    width={size} height={size} fill={shell} aria-hidden>
    <g stroke="#27324b" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      {shape === "sprout" && <path d="M24 15V9Q13 11 12 3Q21 1 24 9Q28 0 36 3Q35 11 24 9" fill="#9fda74" />}
      {shape === "headset" && <path d="M4 27Q0 6 24 6Q48 6 44 27" fill="none" />}
      {[0, 1].map(side => <g key={side} transform={side ? "translate(48) scale(-1 1)" : undefined}>
        {shape === "bear" && <><circle cx="10" cy="14" r="8"/><circle cx="10" cy="14" r="4" fill="#ffe8cf" stroke="none"/></>}
        {shape === "rabbit" && <rect x="11" y="1.5" width="9" height="20" rx="5" transform="rotate(-14 15 12)"/>}
        {(shape === "cat" || shape === "fox") && <path d="M5 25L6 5Q7 3 20 14" />}
        <rect x="1.5" y="23" width="7" height="12" rx="3"/>
      </g>)}
      <rect x="5" y="12" width="38" height="31" rx="14" />
      <path d="M13 17Q16 15 21 15" stroke="white" opacity=".75" />
      <rect x="9" y="19" width="30" height="19" rx="9" fill="#fff9ed" stroke="none" />
      <g fill="#27324b" stroke="none">
        {index % 3 === 1 ? <path d="M14 29Q17 22 20 29M28 29Q31 22 34 29" stroke="#27324b" fill="none"/> :
          <><rect x="15" y="24" width="4" height="6" rx="2"/><rect x="29" y="24" width="4" height="6" rx="2"/></>}
        <path d="M13 32h3m16 0h3" stroke="#fa9994" strokeWidth="2.5"/>
      </g>
      {active ? <ellipse cx="24" cy="32" rx="2.4" ry="2.8" fill="#fb8879"/> : <path d="M21 31q3 4 6 0" fill="none"/>}
    </g>
  </svg>;
}
