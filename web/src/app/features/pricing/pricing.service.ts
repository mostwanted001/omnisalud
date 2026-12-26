import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  CreatePriceListDto, CreateServiceDto, PriceList, PriceListItem, PutItemDto, Service,
  ServiceCategory, ServiceListResponse, ServiceQuery, UpdatePriceListDto, UpdateServiceDto,
} from './pricing.models';

const enc = encodeURIComponent;

@Injectable({ providedIn: 'root' })
export class PricingService {
  private readonly http = inject(HttpClient);

  // Categorías
  categories(archived = false) {
    const params = archived ? new HttpParams().set('archived', 'true') : undefined;
    return this.http.get<ServiceCategory[]>('/api/service-categories', { params });
  }
  createCategory(name: string, sortOrder?: number) {
    return this.http.post<ServiceCategory>('/api/service-categories', sortOrder === undefined ? { name } : { name, sortOrder });
  }
  updateCategory(id: string, dto: { name?: string; sortOrder?: number }) {
    return this.http.patch<ServiceCategory>(`/api/service-categories/${enc(id)}`, dto);
  }
  setCategoryArchived(id: string, archived: boolean) {
    return this.http.patch<ServiceCategory>(`/api/service-categories/${enc(id)}/${archived ? 'archive' : 'unarchive'}`, {});
  }

  // Prestaciones
  services({ q, categoryId, archived = false, page = 1, limit = 20 }: ServiceQuery = {}) {
    let params = new HttpParams().set('page', page).set('limit', limit);
    if (q) params = params.set('q', q);
    if (categoryId) params = params.set('categoryId', categoryId);
    if (archived) params = params.set('archived', 'true');
    return this.http.get<ServiceListResponse>('/api/services', { params });
  }
  createService(dto: CreateServiceDto) {
    return this.http.post<Service>('/api/services', dto);
  }
  updateService(id: string, dto: UpdateServiceDto) {
    return this.http.patch<Service>(`/api/services/${enc(id)}`, dto);
  }
  setServiceArchived(id: string, archived: boolean) {
    return this.http.patch<Service>(`/api/services/${enc(id)}/${archived ? 'archive' : 'unarchive'}`, {});
  }

  // Aranceles
  priceLists(opts: { professionalId?: string; archived?: boolean } = {}) {
    let params = new HttpParams();
    if (opts.professionalId) params = params.set('professionalId', opts.professionalId);
    if (opts.archived) params = params.set('archived', 'true');
    return this.http.get<PriceList[]>('/api/price-lists', { params });
  }
  createPriceList(dto: CreatePriceListDto) {
    return this.http.post<PriceList>('/api/price-lists', dto);
  }
  updatePriceList(id: string, dto: UpdatePriceListDto) {
    return this.http.patch<PriceList>(`/api/price-lists/${enc(id)}`, dto);
  }
  setPriceListArchived(id: string, archived: boolean) {
    return this.http.patch<PriceList>(`/api/price-lists/${enc(id)}/${archived ? 'archive' : 'unarchive'}`, {});
  }

  // Precios de un arancel
  items(priceListId: string) {
    return this.http.get<PriceListItem[]>(`/api/price-lists/${enc(priceListId)}/items`);
  }
  putItem(priceListId: string, serviceId: string, dto: PutItemDto) {
    return this.http.put<PriceListItem>(`/api/price-lists/${enc(priceListId)}/items/${enc(serviceId)}`, dto);
  }
  deleteItem(priceListId: string, serviceId: string) {
    return this.http.delete<void>(`/api/price-lists/${enc(priceListId)}/items/${enc(serviceId)}`);
  }
}