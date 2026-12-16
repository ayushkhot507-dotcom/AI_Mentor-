
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch } from "../api/client";
import { AsyncState } from "../components/AsyncState";
import { ArrowRight, Compass, Route, Spark } from "../components/Icons";
import { friendlyError } from "../lib/friendlyError";

interface Suggestion {
  roleId: string;
  title: string;
  fitPercent: number;
  bestFit: boolean;
}

/** Same token the onboarding form uses for "no role yet" (FR-A05, FR-B14). */
const NOT_SURE = "not_sure";

export function RolesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [errorText, setErrorText] = useState("");
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["role-suggestions"],
    queryFn: () =>
      apiFetch<{ suggestions: Suggestion[] }>("/roles/suggest", {
        method: "POST",
      }),
  });

  const choose = useMutation({
    mutationFn: async (roleId: string) => {
      setErrorText("");
      // TODO(Omkar): confirm the "not sure" body once the select endpoint is merged.
      await apiFetch("/roles/select", { method: "POST", body: JSON.stringify({ roleId }) });
      return apiFetch<{ pathId: string }>("/path/generate", { method: "POST", body: "{}" });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries();
      navigate(`/path/${result.pathId}`);
    },
    onError: (cause) => setErrorText(friendlyError(cause, "We couldn't build that path. Try again.")),
  });

  const busyRole = choose.isPending ? choose.variables : null;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Seven directions</p>
          <h1>Choose a career direction</h1>
          <p className="page-lead">Fit is calculated from what you've rated — no AI call, no black box. Pick one now, or change it later; verified skills carry over.</p>
        </div>
        <span className="pill pill--accent"><Spark size={16} /> Ranked by fit</span>
      </header>

      {errorText && <p className="form-error" role="alert">{errorText}</p>}
      <AsyncState
        loading={isPending}
        error={error}
        empty={data?.suggestions.length === 0}
        emptyTitle="No roles published yet"
        emptyText="A maintainer needs to add a role seed file."
        onRetry={() => void refetch()}
      >
        <div className="role-grid role-grid--app">
          {data?.suggestions.map((role) => (
            <article className={`role-card${role.bestFit ? " role-card--best" : ""}`} key={role.roleId}>
              <span className="role-card__icon"><Route size={22} /></span>
              <div className="role-card__fit">
                <strong>{role.fitPercent}%</strong>
                {role.bestFit && <span className="pill pill--accent">Best fit</span>}
              </div>
              <h2>{role.title}</h2>
              <div className="fit-meter" aria-hidden="true"><i style={{ width: `${role.fitPercent}%` }} /></div>
              <button type="button" className="button button--small" disabled={choose.isPending}
                onClick={() => choose.mutate(role.roleId)}>
                {busyRole === role.roleId ? "Building…" : <>Choose this path <ArrowRight size={15} /></>}
              </button>
            </article>
          ))}

          <article className="role-card" key={NOT_SURE}>
            <span className="role-card__icon"><Compass size={22} /></span>
            <h2>Not sure yet</h2>
            <p>No problem. You'll start with the six Foundation skills and can pick a role any time.</p>
            <button type="button" className="button button--small button--quiet" disabled={choose.isPending}
              onClick={() => choose.mutate(NOT_SURE)}>
              {busyRole === NOT_SURE ? "Building…" : <>Start with the basics <ArrowRight size={15} /></>}
            </button>
          </article>
        </div>
      </AsyncState>
    </div>
  );
}
