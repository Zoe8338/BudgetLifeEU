"use client";

import Link from "next/link";
import { useEffect } from "react";
import { BackButton } from "@/components/BackButton";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="error-page">
      <div className="error-code">!</div>
      <h1>Something went wrong on our side</h1>
      <p>
        The page hit an unexpected error &mdash; not anything you did. Trying again usually fixes it.
        If it keeps happening, it will likely clear up on its own after the next update.
      </p>
      <div className="error-actions">
        <button className="button" type="button" onClick={reset}>
          Try again
        </button>
        <BackButton label="Go back" />
        <Link className="button ghost" href="/">
          Go to the homepage
        </Link>
      </div>
      {error.digest ? <div className="meta">Reference: {error.digest}</div> : null}
    </div>
  );
}
