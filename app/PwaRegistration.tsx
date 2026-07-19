"use client";

import { useEffect } from "react";

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";

export default function PwaRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    window.addEventListener("load", () => {
      navigator.serviceWorker.register(`${BASE_PATH}/sw.js`).catch(() => {
        // Installation support is optional; the app still works as a normal website.
      });
    });
  }, []);

  return null;
}
