import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import type { PlaceView } from "./place";
import { SharePlace } from "./SharePlace";

/** The saved place in the account page: see its name, replace it, delete it. */
export function SavedPlace() {
  const qc = useQueryClient();
  const saved = useQuery<PlaceView>({ queryKey: ["account-place"], queryFn: () => api("/account/place") as Promise<PlaceView> });
  const [error, setError] = useState("");
  const reload = () => qc.invalidateQueries({ queryKey: ["account-place"] });
  const place = saved.data?.place;
  return (
    <section className="grid gap-2 border-t border-border pt-3" data-testid="saved-place">
      <h3 className="font-semibold">موقعي التقريبي</h3>
      <p className="text-sm text-muted-foreground">{place ? place.label || "محفوظ، دون اسم منطقة معروف" : "غير محفوظ"}</p>
      <SharePlace label={place ? "حدّث موقعي" : "شارك موقعي"} onSaved={() => void reload()} />
      {place && <Button type="button" variant="ghost" onClick={() => { setError(""); api("/account/place", "DELETE").then(reload, (cause) => setError(friendlyError(cause))); }} data-testid="button-delete-place">احذف موقعي</Button>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
