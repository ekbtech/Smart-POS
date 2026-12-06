import type { User } from "../../api";
import { ProductsPage } from "./index";

export function AddProductsPage({ user }: { user: User }) {
  return <ProductsPage user={user} mode="add" />;
}
