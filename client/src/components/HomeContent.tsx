/**
 * Explains the site to new visitors and search engines. Shown below the room only while not joined,
 * so it never distracts someone who is studying. Every claim here must match how the app works.
 */
const STEPS = [
  { title: "Join with just a name", text: "No account, no email, no password. Type a display name, a title (like \"CSE student\") and what you're studying today." },
  { title: "Turn on your camera", text: "Your browser asks for the camera only after you press JOIN. The microphone is never used, so nobody can hear you." },
  { title: "Study silently, together", text: "Your tile appears next to everyone else's with a live timer. Stay as long as you like and press LEAVE when you're done." },
];

const PRIVACY = [
  "No sign-up: your session disappears when you leave",
  "No microphone, no audio, no chat",
  "Video goes live to the room and is never recorded",
  "The camera turns on only after you press JOIN",
];

const FAQ = [
  { q: "Is Virtual Library free?", a: "Yes. It's free to use and there's nothing to install. It runs in your web browser." },
  { q: "Do I need an account?", a: "No. You join with a display name only, and nothing is kept after you leave." },
  { q: "Can other people hear me?", a: "No. The microphone is never requested and the video server only accepts camera video, so the room is always silent." },
  { q: "Is my video recorded?", a: "No. Your camera is streamed live to the people in the room and isn't saved anywhere." },
  { q: "What do I need?", a: "A laptop, tablet or phone with a camera and an up-to-date browser such as Chrome, Edge, Firefox or Safari." },
  { q: "How is this different from a video call?", a: "There's no meeting to schedule, nobody to talk to and nothing to reply to. You just see other people focusing, the way you would in a library." },
];

export function HomeContent({ onJoin }: { onJoin: () => void }) {
  return (
    <section className="border-t border-line bg-surface/40" data-testid="home-content" aria-labelledby="home-h1">
      <div className="mx-auto max-w-3xl px-5 py-14 sm:py-20">
        <h1 id="home-h1" className="font-serif text-3xl font-semibold tracking-tight sm:text-4xl">
          A silent virtual study room. Study together online, live.
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-muted">
          Virtual Library recreates the quiet of a real library on the internet. Turn on your camera, see other students
          focusing at the same moment, and get your own work done. No talking, no chat, no sign-up.
        </p>

        <h2 className="mt-12 font-serif text-2xl font-semibold tracking-tight">How it works</h2>
        <ol className="mt-5 grid gap-4 sm:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="rounded-xl border border-line bg-bg p-4">
              <span className="font-serif text-2xl font-semibold text-brass">{i + 1}</span>
              <h3 className="mt-1 font-semibold">{s.title}</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">{s.text}</p>
            </li>
          ))}
        </ol>

        <h2 className="mt-12 font-serif text-2xl font-semibold tracking-tight">Why studying with others helps</h2>
        <p className="mt-3 leading-relaxed text-muted">
          Many people focus better when someone else is working nearby. This is sometimes called <em>body doubling</em>.
          Seeing others at their desks makes it easier to start, harder to drift to your phone, and less lonely during long
          sessions. A virtual study room gives you that library feeling at home, at any hour, without the commute.
        </p>

        <h2 className="mt-12 font-serif text-2xl font-semibold tracking-tight">Who it's for</h2>
        <p className="mt-3 leading-relaxed text-muted">
          School and university students, anyone preparing for exams such as UPSC, JEE, NEET or board exams, people learning
          a new skill, and remote workers who want a quiet "study with me" session. If you get more done in a library than in
          your room, it's for you.
        </p>

        <h2 className="mt-12 font-serif text-2xl font-semibold tracking-tight">Private by design</h2>
        <ul className="mt-4 grid gap-2 sm:grid-cols-2">
          {PRIVACY.map((t) => (
            <li key={t} className="flex gap-2 text-muted"><span aria-hidden="true" className="text-brand">✓</span>{t}</li>
          ))}
        </ul>

        <h2 className="mt-12 font-serif text-2xl font-semibold tracking-tight">Questions</h2>
        <dl className="mt-4 divide-y divide-line">
          {FAQ.map((f) => (
            <div key={f.q} className="py-4">
              <dt className="font-semibold">{f.q}</dt>
              <dd className="mt-1 leading-relaxed text-muted">{f.a}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-12 flex flex-col items-center gap-3 text-center">
          <p className="font-serif text-xl">Ready to focus?</p>
          <button onClick={onJoin} className="btn btn-primary px-8 py-2.5 text-base tracking-wide">JOIN THE LIBRARY</button>
        </div>
      </div>
    </section>
  );
}
