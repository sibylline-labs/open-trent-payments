import { createFileRoute } from "@tanstack/react-router";
import { Receipt } from "../components/Receipt.tsx";

export const Route = createFileRoute("/cost")({ component: Cost });

function Cost() {
  return (
    <section className="reg-teal py-12 lg:py-20">
      <div className="wrap">
        <Receipt />
      </div>
    </section>
  );
}
