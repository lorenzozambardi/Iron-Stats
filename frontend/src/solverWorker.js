import { WorkoutSolver, calculateRest } from './solver';

let activeRunId = 0;

self.onmessage = async (event) => {
  const { type, runId, payload, exercises } = event.data || {};
  if (type === 'cancel') {
    if (runId === activeRunId) {
      activeRunId += 1;
    }
    return;
  }
  if (type !== 'run') return;

  activeRunId = runId;
  const shouldCancel = () => activeRunId !== runId;

  try {
    const solver = new WorkoutSolver(payload, exercises);
    const { bestState, bestCost, cancelled } = await solver.solve(
      payload.iterations ?? 10000,
      50.0,
      null,
      null,
      shouldCancel
    );
    if (cancelled || shouldCancel() || !bestState) {
      self.postMessage({ type: 'cancelled', runId });
      return;
    }

    const outDays = bestState.days.map((day) => day.map((ex) => {
      const muscles = Object.entries(ex.exercise.muscles_distr || {})
        .sort(([, a], [, b]) => {
          const magA = typeof a === 'number' ? a : (a?.magnitude || 0);
          const magB = typeof b === 'number' ? b : (b?.magnitude || 0);
          return magB - magA;
        })
        .slice(0, 2)
        .map(([m]) => m)
        .join(', ');
      return {
        exercise: ex.exercise.name,
        rest: calculateRest(ex.exercise.fatigue),
        muscles,
        sets: ex.sets.map((s) => ({
          base_reps: s.base_reps,
          partial_reps: s.partial_reps,
          rpe: s.rpe,
        })),
      };
    }));

    self.postMessage({
      type: 'done',
      runId,
      days: outDays,
      finalCost: bestCost,
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      runId,
      message: err?.message || 'Solver failed',
    });
  }
};
