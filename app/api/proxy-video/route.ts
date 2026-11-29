import { NextRequest, NextResponse } from 'next/server';
import {
  validateProxyTarget,
  fetchProxyTarget,
  forwardableLength,
  isActiveContentType,
  MEDIA_LIMITS,
} from '@/lib/proxy-guard';

// Nothing in the site calls this route on 2026-11-29; it is kept for forks.
// Only Cloudflare Stream for now. The allow list applies to the URL the caller
// gives; a redirect from there may go to another host, and every hop gets the
// address check in fetchProxyTarget.
const allowedDomains = [
  'customer-dlnbepb8zpz7h846.cloudflarestream.com'
];

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const videoUrl = searchParams.get('url');

  if (!videoUrl) {
    return NextResponse.json({ error: 'Video URL parameter required' }, { status: 400 });
  }

  try {
    // Validate URL: HTTPS, a public address as written, and an allowed host.
    const target = validateProxyTarget(videoUrl);
    if (!target.ok) {
      return NextResponse.json({ error: target.error }, { status: target.status });
    }
    if (!allowedDomains.includes(target.url.hostname)) {
      return NextResponse.json({ error: 'Domain not allowed' }, { status: 403 });
    }

    console.log(`📺 Proxying video: ${target.url.href}`);

    // Fetch the video/manifest file: 30 s over the connection, every redirect
    // and the body; 200 MB, counted; every hop checked.
    const fetched = await fetchProxyTarget(target.url, MEDIA_LIMITS.video, {
      headers: {
        'Accept': 'application/vnd.apple.mpegurl, video/*, */*',
        'Origin': 'https://re.podtards.com',
        'Referer': 'https://re.podtards.com/',
      },
    });
    if (!fetched.ok) {
      console.error(`❌ Video fetch refused or failed: ${fetched.error}`);
      return NextResponse.json({ error: fetched.error }, { status: fetched.status });
    }
    const response = fetched.response;

    if (!response.ok) {
      await fetched.body?.cancel().catch(() => {});
      console.error(`❌ Video fetch failed: ${response.status} ${response.statusText}`);
      return NextResponse.json({
        error: 'Failed to fetch video file',
        status: response.status
      }, { status: response.status });
    }

    // Same-origin response: refuse anything a browser would run or render.
    const upstreamType = response.headers.get('Content-Type');
    if (isActiveContentType(upstreamType)) {
      await fetched.body?.cancel().catch(() => {});
      return NextResponse.json({ error: 'Upstream response is not a video file' }, { status: 415 });
    }

    // Determine content type
    let contentType = upstreamType || 'application/vnd.apple.mpegurl';

    // Handle HLS manifest files
    if (videoUrl.includes('.m3u8')) {
      contentType = 'application/vnd.apple.mpegurl';
    }

    const contentLength = forwardableLength(response);

    // Create response with proper headers for video streaming
    const proxyResponse = new NextResponse(fetched.body, {
      status: response.status,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=3600', // 1 hour for video
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD',
        'Access-Control-Allow-Headers': 'Range, Accept',
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
      },
    });

    // Copy relevant headers from original response
    if (contentLength) {
      proxyResponse.headers.set('Content-Length', contentLength);
    }

    const contentRange = response.headers.get('Content-Range');
    if (contentRange) {
      proxyResponse.headers.set('Content-Range', contentRange);
    }

    console.log(`✅ Video streamed: ${target.url.href} (${contentLength || 'unknown'} bytes)`);
    return proxyResponse;

  } catch (error) {
    // Fetch failures are answered above. Do not echo the message: it can name
    // the upstream host.
    console.error('❌ Video proxy error:', error);
    return NextResponse.json({ error: 'Failed to proxy video file' }, { status: 500 });
  }
}

// Handle OPTIONS requests for CORS preflight
export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
      'Access-Control-Max-Age': '86400', // 24 hours
    },
  });
}
