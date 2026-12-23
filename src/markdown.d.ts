declare module "*.md" {
  const text: string; // imported with { type: "text" }
  export default text;
}
