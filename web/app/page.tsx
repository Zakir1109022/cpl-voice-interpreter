"use client";

import { useState } from "react";
import { CLOSING, FEATURES, HERO, STEPS, type FeatureIcon } from "@/lib/home-content";
import { CreateMeetingPanel } from "./components/create-meeting-panel";
import { IconSpark } from "./components/meeting-room";
import { LANGUAGE_INFO, PAIR_INFO, PAIR_ORDER } from "./components/language-info";

function FeatureIconSvg({ id }: { id: FeatureIcon }) {
  const common = {
    width: 24,
    height: 24,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (id) {
    case "simultaneous":
      // Two overlapping speech waves: speaker and interpretation together.
      return (
        <svg {...common}>
          <path d="M3 12h2l2-5 3 10 2-5h2" />
          <path d="M12 12h2l2-3 2 6 1.5-3H21" />
        </svg>
      );
    case "interpretation-only":
      // Headphones: you hear the interpretation, nothing else.
      return (
        <svg {...common}>
          <path d="M4 15v-3a8 8 0 0 1 16 0v3" />
          <rect x="3" y="14" width="4" height="6" rx="1.5" />
          <rect x="17" y="14" width="4" height="6" rx="1.5" />
        </svg>
      );
    case "invisible":
      // Crossed-out eye: the interpreter never shows in the meeting.
      return (
        <svg {...common}>
          <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z" />
          <circle cx="12" cy="12" r="2.5" />
          <path d="M4 4l16 16" />
        </svg>
      );
    case "signed-link":
      // Link with a check: a signed, tamper-proof meeting link.
      return (
        <svg {...common}>
          <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
          <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
        </svg>
      );
  }
}

function CreateButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn btn--primary" onClick={onClick}>
      Create meeting
    </button>
  );
}

/** Staff home: what the interpreter does, then create a meeting in the slide-over panel. */
export default function Home() {
  const [panelOpen, setPanelOpen] = useState(false);
  const openPanel = () => setPanelOpen(true);

  return (
    <>
      <header className="home-header">
        <div className="home-brand">
          <span className="brand-mark" aria-hidden="true">
            <IconSpark />
          </span>
          <span className="home-brand-name">Meeting Interpreter</span>
        </div>
        <CreateButton onClick={openPanel} />
      </header>

      <main className="home">
        <section className="home-hero" aria-labelledby="home-title">
          <p className="home-eyebrow">{HERO.eyebrow}</p>
          <h1 id="home-title" className="home-title">
            {HERO.title}
          </h1>
          <p className="home-subtitle">{HERO.subtitle}</p>
          <div className="home-hero-actions">
            <CreateButton onClick={openPanel} />
            <ul className="home-pair-chips" aria-label="Language pairs">
              {PAIR_ORDER.map((pair) => (
                <li key={pair} className="chip">
                  {PAIR_INFO[pair].label}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="home-section" aria-labelledby="features-title">
          <h2 id="features-title" className="home-section-title">
            What makes it different
          </h2>
          <div className="feature-grid">
            {FEATURES.map((feature) => (
              <article key={feature.id} className="home-card">
                <span className="home-card-icon">
                  <FeatureIconSvg id={feature.id} />
                </span>
                <h3 className="home-card-title">{feature.title}</h3>
                <p className="home-card-body">{feature.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="home-section" aria-labelledby="pairs-title">
          <h2 id="pairs-title" className="home-section-title">
            Language pairs
          </h2>
          <div className="pair-grid">
            {PAIR_ORDER.map((pair) => {
              const [first, second] = PAIR_INFO[pair].languages;
              return (
                <article key={pair} className="home-card">
                  <h3 className="home-card-title">
                    {LANGUAGE_INFO[first].name} ⇄ {LANGUAGE_INFO[second].name}
                  </h3>
                  <p className="home-card-body" lang="mul">
                    {LANGUAGE_INFO[first].native} ⇄ {LANGUAGE_INFO[second].native}
                  </p>
                </article>
              );
            })}
          </div>
        </section>

        <section className="home-section" aria-labelledby="steps-title">
          <h2 id="steps-title" className="home-section-title">
            How a meeting runs
          </h2>
          <ol className="step-list">
            {STEPS.map((step, index) => (
              <li key={step.title} className="home-card">
                <span className="step-number" aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <h3 className="home-card-title">{step.title}</h3>
                <p className="home-card-body">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="home-closing" aria-labelledby="closing-title">
          <div>
            <h2 id="closing-title" className="home-section-title">
              {CLOSING.title}
            </h2>
            <p className="home-card-body">{CLOSING.subtitle}</p>
          </div>
          <CreateButton onClick={openPanel} />
        </section>
      </main>

      <CreateMeetingPanel open={panelOpen} onClose={() => setPanelOpen(false)} />
    </>
  );
}
