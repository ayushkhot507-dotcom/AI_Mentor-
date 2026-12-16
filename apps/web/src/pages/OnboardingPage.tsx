import { useQuery } from "@tanstack/react-query";
import type { Level } from "@ai-mentor/shared";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch, ApiClientError } from "../api/client";
import { useRoles, type RoleWithSkills } from "../api/queries";
import { AsyncState } from "../components/AsyncState";
import { ArrowRight, Check, Compass } from "../components/Icons";

const stepTitles = ["Your background", "Direction", "Tools you know", "College syllabus", "Skill ratings"];
const levelNames = ["None", "Beginner", "Intermediate", "Advanced"] as const;

const tools = ["C", "Java", "Python", "JavaScript", "TypeScript", "Go", "SQL", "Git", "Linux", "Docker", "React", "Node.js"];
const subjects = ["Computer Networks", "Operating Systems", "Database Management Systems", "Programming", "Software Engineering"];
const foundation = ["python_basics", "git_github", "sql", "linux_cli", "rest_apis", "networking"];

type Draft = {
  qualification: string;
  yearOfStudy: number;
  targetRole: string; // role id, or "not_sure"
  languagesAndTools: string[];
  syllabusSubjects: string[];
  skillClaims: Array<{ skillKey: string; claimedLevel: Level }>;
};

export function OnboardingPage() {
  const navigate = useNavigate();
  const { data: rolesData, isPending, error, refetch } = useRoles();
  const existing = useQuery({
    queryKey: ["onboarding"],
    queryFn: () => apiFetch<any>("/onboarding/form"),
    retry: false,
  });
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [draft, setDraft] = useState<Draft>({
    qualification: "Bachelor's degree", yearOfStudy: 2, targetRole: "not_sure",
    languagesAndTools: [], syllabusSubjects: [], skillClaims: [],
  });

  useEffect(() => {
    const p = existing.data as any;
    if (!p) return;
    setDraft((current) => ({
      ...current,
      qualification: p.qualification || current.qualification,
      yearOfStudy: typeof p.yearOfStudy === "number" ? p.yearOfStudy : current.yearOfStudy,
      targetRole: p.targetRole === "not_sure" ? "not_sure" : (rolesData?.roles.find((r) => r.roleName === p.targetRole)?.roleId ?? current.targetRole),
      languagesAndTools: Array.isArray(p.languagesAndTools) ? p.languagesAndTools : current.languagesAndTools,
      syllabusSubjects: Array.isArray(p.syllabusSubjects) ? p.syllabusSubjects : current.syllabusSubjects,
      skillClaims: Array.isArray(p.skillClaims) ? p.skillClaims : current.skillClaims,
    }));
    if (typeof p.formProgress === "number" && p.formProgress > 0 && p.formProgress < 100) {
      const approxStep = Math.min(stepTitles.length - 1, Math.floor((p.formProgress / 100) * stepTitles.length));
      setStep((s) => (s === 0 ? approxStep : s));
    }
  }, [existing.data, rolesData?.roles]);

  const selectedRole: RoleWithSkills | undefined = rolesData?.roles.find((r) => r.roleId === draft.targetRole);
  const skillKeys = selectedRole ? selectedRole.skills.map((s) => s.skillKey) : foundation;
  const roleName = selectedRole?.roleName ?? "not_sure";

  const toggle = (key: "languagesAndTools" | "syllabusSubjects", value: string) => {
    setDraft((current) => ({
      ...current,
      [key]: current[key].includes(value) ? current[key].filter((v) => v !== value) : [...current[key], value],
    }));
  };

  const setLevel = (skillKey: string, claimedLevel: Level) => {
    setDraft((current) => ({
      ...current,
      skillClaims: [
        ...current.skillClaims.filter((claim) => claim.skillKey !== skillKey),
        { skillKey, claimedLevel },
      ],
    }));
  };

  const payload = () => ({
    qualification: draft.qualification,
    yearOfStudy: draft.yearOfStudy,
    targetRole: roleName,
    languagesAndTools: draft.languagesAndTools,
    syllabusSubjects: draft.syllabusSubjects,
    skillClaims: draft.skillClaims.filter((claim) => skillKeys.includes(claim.skillKey)),
  });

  const save = async (final: boolean) => {
    setBusy(true);
    setErrorText("");
    try {
      const progress = final ? 100 : Math.round(((step + 1) / stepTitles.length) * 100);
      await apiFetch("/onboarding/form", {
        method: final ? "POST" : "PUT",
        body: JSON.stringify({ ...payload(), formProgress: progress }),
      });
      if (final) navigate(roleName === "not_sure" ? "/roles" : "/dashboard");
      else setStep((n) => Math.min(n + 1, stepTitles.length - 1));
    } catch (cause) {
      setErrorText(cause instanceof ApiClientError ? cause.message : "We couldn't save that step. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Your profile</p>
          <h1>Let's start with what you know.</h1>
          <p className="page-lead">Five small steps. Each one saves as you go â€” you can leave and come back.</p>
        </div>
        <span className="pill pill--accent"><Compass size={16} /> Step {step + 1} of {stepTitles.length}</span>
      </header>

      <div className="onboarding-layout">
        <ol className="onboarding-steps" aria-label="Onboarding steps">
          {stepTitles.map((title, index) => (
            <li key={title} className={index === step ? "is-current" : index < step ? "is-done" : ""}>
              <span>{index < step ? <Check size={15} /> : index + 1}</span>{title}
            </li>
          ))}
        </ol>

        <section className="surface onboarding-panel">
          {errorText && <p className="form-error" role="alert">{errorText}</p>}

          {step === 0 && (
            <>
              <p className="surface__label">About you</p>
              <h2>Where are you in your studies?</h2>
              <div className="field">
                <label htmlFor="qualification">Qualification</label>
                <select id="qualification" value={draft.qualification} onChange={(e) => setDraft({ ...draft, qualification: e.target.value })}>
                  <option>Bachelor's degree</option><option>Master's degree</option>
                  <option>Diploma</option><option>Higher secondary</option><option>Other</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="year">Year of study</label>
                <input id="year" type="number" min={1} max={6} value={draft.yearOfStudy}
                  onChange={(e) => setDraft({ ...draft, yearOfStudy: Number(e.target.value) })} />
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <p className="surface__label">Direction</p>
              <h2>Which role are you aiming for?</h2>
              <p className="muted">Pick one, or tell us you're not sure yet â€” we'll rank the paths by fit.</p>
              <AsyncState loading={isPending} error={error} onRetry={() => void refetch()}>
                <div className="choice-grid">
                  <button type="button" className={`choice${draft.targetRole === "not_sure" ? " is-selected" : ""}`}
                    onClick={() => setDraft({ ...draft, targetRole: "not_sure", skillClaims: [] })}>
                    <Compass size={20} /><strong>Not sure yet</strong><small>Show me my options</small>
                  </button>
                  {rolesData?.roles.map((role) => (
                    <button type="button" key={role.roleId}
                      className={`choice${draft.targetRole === role.roleId ? " is-selected" : ""}`}
                      onClick={() => setDraft({ ...draft, targetRole: role.roleId, skillClaims: [] })}>
                      <Check size={20} /><strong>{role.roleName}</strong><small>{role.skills.length} skills</small>
                    </button>
                  ))}
                </div>
              </AsyncState>
            </>
          )}

          {step === 2 && (
            <>
              <p className="surface__label">Tools</p>
              <h2>What have you used before?</h2>
              <p className="muted">Tick anything you've written code in. This only sets a starting point â€” the quiz decides your level.</p>
              <div className="chip-grid">
                {tools.map((tool) => (
                  <button type="button" key={tool}
                    className={`chip${draft.languagesAndTools.includes(tool) ? " is-selected" : ""}`}
                    aria-pressed={draft.languagesAndTools.includes(tool)}
                    onClick={() => toggle("languagesAndTools", tool)}>{tool}</button>
                ))}
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <p className="surface__label">College syllabus</p>
              <h2>Which subjects have you covered?</h2>
              <p className="muted">Each ticked subject gives a Beginner head start in its matching skill â€” still unverified.</p>
              <div className="choice-grid choice-grid--wide">
                {subjects.map((subject) => (
                  <button type="button" key={subject}
                    className={`choice${draft.syllabusSubjects.includes(subject) ? " is-selected" : ""}`}
                    aria-pressed={draft.syllabusSubjects.includes(subject)}
                    onClick={() => toggle("syllabusSubjects", subject)}>
                    <Check size={18} /><strong>{subject}</strong><small>Beginner head start</small>
                  </button>
                ))}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <p className="surface__label">Skill ratings</p>
              <h2>Be honest. We'll verify it later.</h2>
              <p className="muted">Rate the skills for {roleName === "not_sure" ? "the foundation path" : roleName}.</p>
              <div className="rating-list">
                {skillKeys.map((key) => {
                  const level = draft.skillClaims.find((claim) => claim.skillKey === key)?.claimedLevel ?? 0;
                  return (
                    <div className="rating-row" key={key}>
                      <strong>{key.replaceAll("_", " ")}</strong>
                      <div className="segmented" role="group" aria-label={`${key} level`}>
                        {levelNames.map((name, value) => (
                          <button type="button" key={name}
                            className={level === value ? "is-selected" : ""}
                            aria-pressed={level === value}
                            onClick={() => setLevel(key, value as Level)}>{name}</button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <div className="onboarding-actions">
            <button className="button button--quiet" type="button" disabled={step === 0 || busy}
              onClick={() => setStep((n) => n - 1)}>Back</button>
            <button className="button" type="button" disabled={busy}
              onClick={() => void save(step === stepTitles.length - 1)}>
              {busy ? <><span className="spinner spinner--small" /> Savingâ€¦</>
                : step === stepTitles.length - 1 ? <>Finish setup <ArrowRight size={17} /></> : <>Save &amp; continue <ArrowRight size={17} /></>}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
