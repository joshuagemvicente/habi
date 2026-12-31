import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AmbientVideo, TerminalBackdrop } from "@/components/landing-media";
import { HabiMark } from "@/components/habi-mark";
import { habiRepoUrl, homeImageUrl, homeJsonLd, pageMeta } from "@/lib/shared";
import "@/styles/landing.css";

export const Route = createFileRoute("/")({
  component: Home,
  head: () => ({
    ...pageMeta({
      title: "Habi — Terminal orchestration for coding agents",
      imageUrl: homeImageUrl,
      path: "/",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify(homeJsonLd(faq)),
      },
    ],
  }),
});

function Brand() {
  return (
    <Link to="/" className="landing-brand" aria-label="Habi home">
      <HabiMark size={30} />
      habi
    </Link>
  );
}

function QuickstartLink({ className }: { className?: string }) {
  return (
    <Link to="/docs/$" params={{ _splat: "quickstart" }} className={className}>
      Read the quickstart
    </Link>
  );
}

const installCommand = "curl -fsSL https://habicli.cc/install.sh | bash";

function InstallCommand() {
  const [status, setStatus] = useState<"idle" | "copied" | "selected">("idle");
  const commandRef = useRef<HTMLElement>(null);

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(installCommand);
      setStatus("copied");
    } catch {
      const selection = window.getSelection();
      if (selection && commandRef.current) {
        const range = document.createRange();
        range.selectNodeContents(commandRef.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setStatus("selected");
    }
  }

  return (
    <div className="landing-install">
      <code ref={commandRef}>{installCommand}</code>
      <button
        type="button"
        onClick={copyCommand}
        aria-label="Copy install command"
      >
        {status === "copied" ? "Copied" : "Copy"}
      </button>
      <span className="sr-only" role="status">
        {status === "copied"
          ? "Install command copied."
          : status === "selected"
            ? "Copy unavailable. Copy the command manually."
            : ""}
      </span>
    </div>
  );
}

const agentNames = {
  claudecode: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  geminicli: "Gemini CLI",
  opencode: "OpenCode",
  pi: "Pi",
};
const agents = Object.keys(agentNames) as (keyof typeof agentNames)[];
const productNames = { ...agentNames, github: "GitHub" };

const colorIcons = ["claudecode", "codex", "antigravity", "geminicli"];

function BrandIcon({ slug }: { slug: string }) {
  if (colorIcons.includes(slug)) {
    return (
      <img
        className="landing-product-icon"
        src={`/brands/${slug}-color.svg`}
        alt=""
      />
    );
  }

  // Its press kit has the icon as an image only.
  if (slug === "rex")
    return (
      <img
        className="landing-product-icon"
        src="/brands/rex.png"
        alt=""
        loading="lazy"
      />
    );

  return (
    <span
      className="landing-product-icon landing-brand-swatch"
      data-brand={slug}
      aria-hidden="true"
    >
      <span style={{ maskImage: `url(/brands/${slug}.svg)` }} />
    </span>
  );
}

function Product({ name }: { name: keyof typeof productNames }) {
  return (
    <span className="landing-product">
      <BrandIcon slug={name} />
      {productNames[name]}
    </span>
  );
}

const terminals = [
  ["ghostty", "Ghostty"],
  ["rex", "Rex"],
  ["alacritty", "Alacritty"],
  ["iterm2", "iTerm2"],
  ["kitty", "Kitty"],
  ["wezterm", "WezTerm"],
  ["warp", "Warp"],
];

/** The questions on the page and in its FAQ data. `a` is the plain text; `body` shows it with links. */
const faq: { q: string; a: string; body?: ReactNode }[] = [
  {
    q: "What is Habi?",
    a: "Habi is an open-source terminal application that runs the coding agents installed on your computer. It runs Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, and Pi in threads, with approvals and delegation between agents.",
  },
  {
    q: "Which coding agents does Habi support?",
    a: "Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, and Pi. Habi starts the agent program that is on your computer, and can install a missing one for you.",
  },
  {
    q: "How do I install Habi?",
    a: `Run ${installCommand} in your terminal. The installer adds Bun if it is missing. Then run habi in your project and press Ctrl+N to start a thread.`,
    body: (
      <>
        Run <code>{installCommand}</code> in your terminal. The installer adds
        Bun if it is missing. Then run <code>habi</code> in your project and
        press <code>Ctrl+N</code> to start a thread.
      </>
    ),
  },
  {
    q: "Is Habi free?",
    a: "Yes. Habi is free and open source under the MIT license. It does not call a model API. Each agent uses its own account and plan.",
  },
  {
    q: "Do I need a separate account for Habi?",
    a: "No. Each agent uses its own account or API keys. Refer to the agents overview to sign in.",
    body: (
      <>
        No. Each agent uses its own account or API keys. Refer to the{" "}
        <Link to="/docs/$" params={{ _splat: "agents" }}>
          agents overview
        </Link>{" "}
        to sign in.
      </>
    ),
  },
  {
    q: "Which systems and terminals does Habi run on?",
    a: `Habi runs on macOS and Linux, in a terminal of 80 columns by 24 rows or larger. Native Windows is not tested. It works in ${terminals.map(([, name]) => name).join(", ")}, and other terminals.`,
  },
  {
    q: "Where do agents make changes?",
    a: "Agents work directly in the folder you select. Threads in the same folder share files, so commit your work before starting.",
  },
  {
    q: "How can I give feedback?",
    a: "Share your experience or report an issue on GitHub.",
    body: (
      <>
        Share your experience or report an issue on{" "}
        <a href={`${habiRepoUrl}/issues`}>
          <Product name="github" />
        </a>
        .
      </>
    ),
  },
];

function TerminalScreenshot() {
  return (
    <figure className="landing-preview landing-screenshot">
      <TerminalBackdrop />
      <img
        src="/media/habi-terminal.png"
        alt="Habi’s terminal interface with the new thread dialog open"
        width="2022"
        height="1116"
        loading="lazy"
        decoding="async"
      />
    </figure>
  );
}

function Home() {
  const featuresRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const grid = featuresRef.current;
    if (!grid || !("IntersectionObserver" in window)) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        grid.dataset.entered = "";
        observer.disconnect();
      },
      { threshold: 0.2 },
    );

    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="landing">
      <header className="landing-header landing-wrap landing-night">
        <Brand />
        <nav aria-label="Main navigation">
          <a href="#workflow">Workflow</a>
          <Link to="/docs/$" params={{ _splat: "" }}>
            Docs
          </Link>
          <a href={habiRepoUrl}>
            <Product name="github" />
          </a>
        </nav>
      </header>

      <main>
        <section
          className="landing-hero landing-night"
          aria-labelledby="landing-title"
        >
          <div className="landing-wrap">
            <h1 id="landing-title">
              Your coding agents.
              <br className="landing-hero-break" /> One terminal.
            </h1>
            <p className="landing-intro">
              Run <Product name="claudecode" />, <Product name="codex" />,{" "}
              <Product name="opencode" />, and more in threads, review commands,
              and delegate tasks in this open-source alpha.
            </p>
            <InstallCommand />
            <QuickstartLink className="landing-primary" />
          </div>
        </section>

        <section
          id="workflow"
          className="landing-band landing-wrap"
          aria-labelledby="workflow-title"
        >
          <div className="landing-band-copy">
            <h2 id="workflow-title">
              Work in threads.
              <br />
              Stay in control.
            </h2>
            <p>
              Give each task a conversation. Review what the agent wants to run
              before you let it proceed.
            </p>
            <div
              className="landing-agents"
              role="group"
              aria-label="Supported agents"
            >
              {agents.map((name) => (
                <Product key={name} name={name} />
              ))}
            </div>
          </div>
          <TerminalScreenshot />
        </section>

        <section
          className="landing-terminal-support landing-wrap"
          aria-labelledby="terminal-support-title"
        >
          <h2 id="terminal-support-title">
            Use the terminal you already know.
          </h2>
          <ul>
            {terminals.map(([slug, name]) => (
              <li key={slug}>
                <span className="landing-product">
                  <BrandIcon slug={slug} />
                  {name}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <div className="landing-wrap" aria-hidden="true">
          <div className="landing-panorama">
            <AmbientVideo variant="coast" />
            <div className="landing-trail" aria-hidden="true" />
          </div>
        </div>

        <section
          className="landing-workflow landing-wrap"
          aria-labelledby="approvals-title"
        >
          <div className="landing-workflow-copy">
            <h2 id="approvals-title">See what runs next.</h2>
            <p className="landing-intro">
              New threads start in Supervised mode. When an agent asks to run a
              command or change a file, review the request from your terminal.
              Pi uses its own approval rules.
            </p>
          </div>
          <div className="landing-ink-stage">
            <AmbientVideo variant="ink" />
            <div className="landing-command-card">
              <span>Permission requested</span>
              <code>$ bun test</code>
              <small>Review this command before it runs.</small>
            </div>
          </div>
        </section>

        <section
          className="landing-features landing-wrap"
          aria-labelledby="features-title"
        >
          <h2 id="features-title">From prompt to follow-up.</h2>
          <div className="landing-feature-grid" ref={featuresRef}>
            <article>
              <code aria-hidden="true">Ctrl + N</code>
              <h3>Start a thread</h3>
              <p>
                Pick any of your installed agents, select a folder, and send
                your first prompt.
              </p>
            </article>
            <article>
              <code aria-hidden="true">↳</code>
              <h3>Delegate a task</h3>
              <p>
                Send a focused task to a child thread and follow its progress in
                Habi.
              </p>
            </article>
            <article>
              <code aria-hidden="true">F4</code>
              <h3>Use your existing account</h3>
              <p>
                Sign in to your agent and use the CLI already installed on your
                machine.
              </p>
            </article>
          </div>
        </section>

        <section
          className="landing-delegation landing-wrap"
          aria-labelledby="delegation-title"
        >
          <div>
            <h2 id="delegation-title">Give a task its own thread.</h2>
            <p>
              Delegate a focused job and follow its progress while the original
              conversation stays in view.
            </p>
          </div>
          <figure className="landing-thread-map">
            <div className="landing-thread-node">
              <Product name="claudecode" />
              <strong>Plan the change</strong>
              <span>Parent thread</span>
            </div>
            <div className="landing-thread-link" aria-hidden="true">
              <span />
            </div>
            <div className="landing-thread-node">
              <Product name="codex" />
              <strong>Run the tests</strong>
              <span>Delegated task</span>
            </div>
            <figcaption>Example delegation</figcaption>
          </figure>
        </section>

        <section
          className="landing-start landing-wrap"
          aria-labelledby="start-title"
        >
          <div>
            <h2 id="start-title">Try it in your terminal.</h2>
            <p>
              Install Habi, then follow the quickstart to open your first
              thread.
            </p>
            <QuickstartLink className="landing-primary" />
          </div>
          <InstallCommand />
        </section>

        <section
          className="landing-faq landing-wrap"
          aria-labelledby="faq-title"
        >
          <h2 id="faq-title">Before you start.</h2>
          <div>
            {faq.map(({ q, a, body }) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{body ?? a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className="landing-footer landing-night">
        <div className="landing-birds" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <div className="landing-footer-inner landing-wrap">
          <div className="landing-footer-copy">
            <h2>Open a thread.</h2>
            <QuickstartLink />
          </div>
          <div className="landing-footer-links">
            <Brand />
            <nav aria-label="Footer navigation">
              <Link to="/docs/$" params={{ _splat: "" }}>
                Docs
              </Link>
              <a href={habiRepoUrl}>
                <Product name="github" />
              </a>
            </nav>
          </div>
        </div>
      </footer>
    </div>
  );
}
