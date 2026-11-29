import { NextRequest, NextResponse } from 'next/server';
import {
  validateProxyTarget,
  fetchProxyTarget,
  forwardableLength,
  isAllowedMediaType,
  IMAGE_TYPES,
  hardeningHeadersFor,
  MEDIA_LIMITS,
} from '@/lib/proxy-guard';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);

    // HTTPS only, and no private, local, link-local or multicast address as
    // written. The fetch below checks again after DNS and on every redirect.
    const target = validateProxyTarget(searchParams.get('url'));
    if (!target.ok) {
      return NextResponse.json({ success: false, error: target.error }, { status: target.status });
    }

    // 15 s over the connection, every redirect and the body; 64 MB, counted.
    const fetched = await fetchProxyTarget(target.url, MEDIA_LIMITS.image, {
      headers: { Accept: 'image/*' },
    });
    if (!fetched.ok) {
      return NextResponse.json({ success: false, error: fetched.error }, { status: fetched.status });
    }
    const response = fetched.response;

    if (!response.ok) {
      await fetched.body?.cancel().catch(() => {});
      return NextResponse.json({
        success: false,
        error: `Failed to fetch image: ${response.status} ${response.statusText}`
      }, { status: response.status });
    }

    // The response is served from this origin: an upstream page or script
    // passed through would run as this site. Only images get past here.
    const upstreamType = response.headers.get('content-type');
    if (!isAllowedMediaType(upstreamType, IMAGE_TYPES)) {
      await fetched.body?.cancel().catch(() => {});
      return NextResponse.json(
        { success: false, error: 'Upstream response is not an image' },
        { status: 415 }
      );
    }
    const contentType = upstreamType || 'image/jpeg';

    // Set headers for image serving
    const headers = new Headers();
    headers.set('Content-Type', contentType);
    const contentLength = forwardableLength(response);
    if (contentLength) headers.set('Content-Length', contentLength);
    headers.set('Cache-Control', 'public, max-age=3600, s-maxage=86400'); // 1 hour client, 24 hours CDN
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD');
    headers.set('X-Image-Proxy', 're.podtards.com');
    headers.set('Vary', 'Accept-Encoding');
    for (const [key, value] of Object.entries(hardeningHeadersFor(contentType))) {
      headers.set(key, value);
    }

    // Streamed, and counted on the way through: it stops at the size limit.
    return new NextResponse(fetched.body, {
      status: 200,
      headers
    });

  } catch (error) {
    // Fetch failures are answered above. Do not echo the message: it can name
    // the upstream host.
    console.error('Image proxy error:', error);
    return NextResponse.json({ success: false, error: 'Image proxy error' }, { status: 500 });
  }
}

// Handle OPTIONS requests for CORS
export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
