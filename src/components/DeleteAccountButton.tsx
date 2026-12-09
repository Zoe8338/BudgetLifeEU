"use client";

import { useState } from "react";
import { deleteAccount } from "@/app/actions";

export function DeleteAccountButton() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!confirming) {
    return (
      <button className="button danger" type="button" onClick={() => setConfirming(true)}>
        Delete my account and saved products
      </button>
    );
  }

  return (
    <div role="alertdialog" aria-label="Confirm account deletion" className="card" style={{ padding: 16 }}>
      <strong>Delete my account and saved products?</strong>
      <p style={{ margin: "8px 0", lineHeight: 1.6 }}>
        This permanently removes your email address, your saved products, your notification settings and your
        notification records. You will stop receiving alerts. Copies may persist temporarily in backups before
        they are rotated out. This cannot be undone.
      </p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button
          className="button danger"
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await deleteAccount();
          }}
        >
          {busy ? "Deleting…" : "Yes, delete everything"}
        </button>
        <button className="button ghost" type="button" disabled={busy} onClick={() => setConfirming(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
