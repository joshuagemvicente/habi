import { lazy, Suspense, useEffect, useRef, useState } from "react";

const GrainGradient = lazy(async () => ({
  default: (await import("@paper-design/shaders-react")).GrainGradient,
}));

export function TerminalBackdrop() {
  const backdropRef = useRef<HTMLDivElement>(null);
  const [showShader, setShowShader] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  useEffect(() => {
    const target = backdropRef.current;
    if (!target) return;

    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let inView = false;
    let supportsWebGL: boolean | undefined;
    const update = () => {
      if (!inView || preference.matches) {
        setShowShader(false);
        return;
      }

      if (supportsWebGL === undefined) {
        const context = document.createElement("canvas").getContext("webgl2");
        supportsWebGL = Boolean(context);
        context?.getExtension("WEBGL_lose_context")?.loseContext();
      }
      setShowShader(supportsWebGL);
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      update();
    });

    observer.observe(target);
    preference.addEventListener("change", update);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", update);
    };
  }, []);

  return (
    <div
      ref={backdropRef}
      className="landing-backdrop"
      aria-hidden="true"
      onPointerEnter={(event) => setIsHovered(event.pointerType === "mouse")}
      onPointerLeave={() => setIsHovered(false)}
    >
      {showShader && (
        <Suspense fallback={null}>
          <GrainGradient
            className="landing-shader"
            colors={["#151515", "#575757", "#aeaeae", "#e6e6e6"]}
            colorBack="#121212"
            shape="wave"
            softness={0.66}
            intensity={0.55}
            noise={0.26}
            speed={isHovered ? 0.26 : 0}
          />
        </Suspense>
      )}
    </div>
  );
}

export function AmbientVideo({ variant }: { variant: "coast" | "ink" }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video || !("IntersectionObserver" in window)) return;

    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    const syncPlayback = () => {
      if (visible && !document.hidden && !preference.matches) {
        void video.play().catch(() => {});
      } else {
        video.pause();
      }
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting && entry.intersectionRatio >= 0.3;
        syncPlayback();
      },
      { threshold: 0.3 },
    );

    observer.observe(video);
    preference.addEventListener("change", syncPlayback);
    document.addEventListener("visibilitychange", syncPlayback);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", syncPlayback);
      document.removeEventListener("visibilitychange", syncPlayback);
      video.pause();
    };
  }, []);

  return (
    <video
      ref={ref}
      className={variant === "coast" ? "landing-coast" : "landing-video"}
      aria-hidden="true"
      muted
      loop
      playsInline
      preload="none"
      poster={`/media/${variant}.jpg`}
      src={`/media/${variant}.mp4`}
    />
  );
}
