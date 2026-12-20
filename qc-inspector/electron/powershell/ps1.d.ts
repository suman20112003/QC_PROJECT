// PowerShell scripts are bundled as text (esbuild loader '.ps1': 'text').
declare module '*.ps1' {
  const text: string;
  export default text;
}
