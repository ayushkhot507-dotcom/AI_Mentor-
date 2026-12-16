
/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { RolesPage } from "./RolesPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RolesPage", () => {
  it("requests suggestions using POST and renders the returned roles", async () => {
    const suggestions = {
      suggestions: [
        {
          roleId: "role-1",
          title: "Data Analyst",
          fitPercent: 85,
          bestFit: true,
        },
        {
          roleId: "role-2",
          title: "Software Engineer",
          fitPercent: 70,
          bestFit: false,
        },
      ],
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(suggestions), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <RolesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });

    const requestUrl = String(fetchMock.mock.calls[0][0]);

    expect(requestUrl).toMatch(/\/api\/v1\/roles\/suggest$/);
    expect(fetchMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        method: "POST",
      }),
    );

    expect(await screen.findByRole("heading", {
      name: "Data Analyst",
    })).toBeTruthy();

    expect(screen.getByRole("heading", {
      name: "Software Engineer",
    })).toBeTruthy();

    expect(screen.getByText("85%")).toBeTruthy();
    expect(screen.getByText("Best fit")).toBeTruthy();
  });
});
