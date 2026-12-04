import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type ComparisonChartRow = { label: string; current: number | null; previous: number | null };

const money = (value: number) => new Intl.NumberFormat("en-KE", {
  style: "currency", currency: "KES", maximumFractionDigits: 2,
}).format(value);

export default function ReportComparisonChart({
  rows, valueKind = "currency",
}: { rows: ComparisonChartRow[]; valueKind?: "currency" | "quantity" }) {
  const data = rows.filter((row) => row.current !== null || row.previous !== null);
  const formatValue = (value: number) => valueKind === "quantity"
    ? `${value.toLocaleString("en-KE", { maximumFractionDigits: 3 })} units`
    : money(value);
  return <div className="report-chart comparison-chart">
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 8, right: 12, bottom: 8, left: 8 }}>
        <CartesianGrid stroke="#edf0eb" vertical={false} />
        <XAxis dataKey="label" tick={{ fill: "#68746a", fontSize: 10 }} axisLine={false} tickLine={false} interval={0} />
        <YAxis tick={{ fill: "#879188", fontSize: 10 }} axisLine={false} tickLine={false} width={44} />
        <Tooltip formatter={(value) => formatValue(Number(value ?? 0))} />
        <Legend />
        <Bar dataKey="current" name="Current period" fill="#4c8056" radius={[4, 4, 0, 0]} maxBarSize={38} />
        <Bar dataKey="previous" name="Previous period" fill="#a8b8a7" radius={[4, 4, 0, 0]} maxBarSize={38} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
