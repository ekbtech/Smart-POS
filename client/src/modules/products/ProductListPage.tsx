import type { User } from "../../api";
import { ProductsPage } from "./index";

export function ProductListPage({ user }: { user: User }) {
  return <ProductsPage user={user} mode="list" />;
}
