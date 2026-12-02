import { useGetOrders } from "@workspace/api-client-react";
import { useAccount } from "@/account/Account";
import { nextAction } from "@/lib/marketplace";
import { roleIn, type OrderView } from "./OrderCard";

/** Orders waiting on the signed-in user — drives the bell dot. Real data only. */
export function useActionableOrders() {
  const { user } = useAccount();
  const orders = useGetOrders(undefined, {
    query: {
      enabled: !!user,
      staleTime: 30000,
      refetchInterval: 60000,
    } as never,
  });
  const list = ((orders.data ?? []) as OrderView[]).filter((o) =>
    nextAction(o.status, roleIn(o, user?.id)),
  );
  return { list, query: orders };
}
