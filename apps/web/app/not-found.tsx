import Link from 'next/link';
export default function NotFound() {
  return (
    <div className="py-20 text-center">
      <h1 className="text-3xl font-semibold">Page not found</h1>
      <Link href="/" className="mt-4 inline-block text-sea underline">
        Back home
      </Link>
    </div>
  );
}
