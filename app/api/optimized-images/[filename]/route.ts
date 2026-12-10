import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { IMAGE_CONTENT_TYPES, resolveImageFile } from '@/lib/image-file-name';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const { filename } = await params;
    const optimizedDir = path.join(process.cwd(), 'data', 'optimized-images');

    // Accept only a known image file name inside the folder.
    const filePath = resolveImageFile(optimizedDir, filename);
    if (!filePath) {
      return NextResponse.json({ 
        success: false, 
        error: 'Optimized image not found' 
      }, { status: 404 });
    }
    
    // Read file
    const fileBuffer = fs.readFileSync(filePath);
    const stats = fs.statSync(filePath);
    
    // Determine content type
    const contentType = IMAGE_CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'image/jpeg';
    
    // Set headers with aggressive caching for optimized images
    const headers = new Headers();
    headers.set('Content-Type', contentType);
    headers.set('Content-Length', fileBuffer.length.toString());
    headers.set('Cache-Control', 'public, max-age=31536000, immutable'); // 1 year, immutable
    headers.set('ETag', `"${stats.mtime.getTime()}"`);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD');
    headers.set('X-Optimized-By', 're.podtards.com');
    headers.set('X-Image-Size', `${fileBuffer.length} bytes`);
    headers.set('Vary', 'Accept-Encoding');
    
    return new NextResponse(fileBuffer, {
      status: 200,
      headers
    });
    
  } catch (error) {
    console.error('Error serving optimized image:', error);
    return NextResponse.json({ 
      success: false, 
      error: 'Internal error' 
    }, { status: 500 });
  }
}
