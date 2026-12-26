"use client";

import { useEffect } from "react";
import { trackGoal } from "../lib/metrika";

// Only the server-confirmed success notice mounts this after a form submission.
export function JoinSuccessGoal() {
  useEffect(() => {
    trackGoal("trip_join");
  }, []);
  return null;
}
