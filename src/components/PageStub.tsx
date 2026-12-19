interface PageStubProps {
  title: string;
  description: string;
}

export default function PageStub({ title, description }: PageStubProps) {
  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm text-slate-500">{description}</p>
      <div className="mt-8 flex h-64 items-center justify-center rounded-lg border-2 border-dashed border-slate-200 text-sm text-slate-400">
        Coming soon
      </div>
    </div>
  );
}
