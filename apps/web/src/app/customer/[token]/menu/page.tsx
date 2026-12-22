import { MenuCatalogView } from '../../../../components/customer/MenuCatalogView';

interface CustomerMenuPageProps {
  params: {
    token: string;
  };
}

export default function CustomerMenuPage({ params }: CustomerMenuPageProps) {
  return <MenuCatalogView token={decodeURIComponent(params.token)} />;
}
