import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LabelPrint } from '@/components/ui/LabelPrint';
import { isValidEAN13 } from '@/lib/utils';
import { useProductStore, type Product } from '@/stores/useProductStore';

const product = (id: string, over: Partial<Product> = {}): Product => ({
  id, nom: id, categorie: 'Autre', codeBarre: '', prixAchat: 100, prixVente: 500,
  stock: 7, seuilAlerte: 1, ...over,
});

const printLabels = vi.fn();

// Le premier rendu d'une fenêtre Radix dans jsdom dépasse 5 s sur un poste chargé.
describe('LabelPrint', { timeout: 20_000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    printLabels.mockReset().mockResolvedValue({ ok: true });
    window.legwan = {
      printer: { list: async () => ['Etiqueteuse'], printLabels },
    } as unknown as Window['legwan'];
    useProductStore.setState({
      products: [
        product('Savon', { codeBarre: '4006381333931' }),
        product('Riz vrac'),
        product('Robe', { variantAxes: ['Taille'] }),
      ],
    });
  });
  afterEach(() => { delete window.legwan; });

  it('imprime la quantité demandée, au prix de vente', async () => {
    render(<LabelPrint initialIds={['Savon']} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/étiquettes - Savon/), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /^Imprimer/ }));
    await waitFor(() => expect(printLabels).toHaveBeenCalledTimes(1));
    const job = printLabels.mock.calls[0][0];
    expect(job.html.split('<div class="label">')).toHaveLength(4);
    expect(job.html).toContain('500 FCFA');
    expect([job.widthMm, job.heightMm]).toEqual([210, 297]);
  });

  it('génère un code unique pour les articles qui n’en ont pas, puis les imprime', async () => {
    render(<LabelPrint initialIds={['Riz vrac']} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: /^Imprimer/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Générer les codes manquants' }));
    const code = useProductStore.getState().products[1].codeBarre;
    expect(isValidEAN13(code)).toBe(true);
    expect(code.startsWith('2')).toBe(true);
    // Le code existant et le parent de déclinaisons ne bougent pas.
    expect(useProductStore.getState().products[0].codeBarre).toBe('4006381333931');
    expect(useProductStore.getState().products[2].codeBarre).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /^Imprimer/ }));
    await waitFor(() => expect(printLabels.mock.calls[0][0].html).toContain(code));
  });

  it('ne propose pas un parent de déclinaisons', () => {
    render(<LabelPrint initialIds={[]} onClose={() => {}} />);
    expect(screen.queryByText('Robe')).toBeNull();
    expect(screen.getByText('Savon')).toBeInTheDocument();
  });
});
