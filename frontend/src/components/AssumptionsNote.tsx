export function AssumptionsNote() {
  return (
    <section className="assumptions" aria-label="Assumptions">
      <p>
        ETAs assume a driver who starts with full hours: a 30-minute break after 8 hours of driving and a 10-hour rest after 11
        hours. Speed up to 65 mph; no traffic. Wind risk uses sustained wind.
      </p>
      <p>Miles per level are estimated from checkpoints: each checkpoint stands for the road nearest to it.</p>
    </section>
  );
}
